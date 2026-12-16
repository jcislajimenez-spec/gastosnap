import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Camera, Plus, PieChart as PieChartIcon, List, Loader2, Check, X, Trash2, Settings, TrendingUp, TrendingDown, AlertCircle, LogOut, Download, Image as ImageIcon, UserPlus, Search, Lock, Pencil, PenLine, Fuel } from 'lucide-react';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend, Bar, XAxis, YAxis, CartesianGrid, ReferenceLine, ComposedChart, LabelList } from 'recharts';
import { format, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import { prepareImage, ReceiptData } from './services/gemini';
import { classifyOcrFailure, dateReviewAfterEdit, dateReviewFrom, dateWarningText, normalizeOcrResponse, OCR_FAILURE_MESSAGES, ocrNoticeFor, validateDraft, type DateReview } from './lib/ocr';
import { cn } from './lib/utils';
import MonthView from './components/dashboard/MonthView';
import EvolutionView from './components/dashboard/EvolutionView';
import CategoryTrendView from './components/dashboard/CategoryTrendView';
import TopSpendingView from './components/dashboard/TopSpendingView';
import SavingsView from './components/savings/SavingsView';
import SpendingIncreasesView from './components/dashboard/SpendingIncreasesView';
import { addMonths, buildAnalytics, monthSummary, parseTicketDate } from './lib/analytics';
import { motion, AnimatePresence } from 'motion/react';
import * as XLSX from 'xlsx';

export interface Expense {
  id: string;
  merchant: string;
  amount: number;
  date: string;
  category: string;
  imageUrl?: string;
  createdAt: string;
  userName: string;               // lo que se muestra (con «Principal» si no hay usuario)
  rawUserName?: string | null;    // usuario original de Neon, para los análisis
}

// R3: el anillo «Por Categoría» y el «Histórico Mensual» de 6 meses quedan ocultos (duplicaban el resumen F1 y
// el histórico de 12 meses con límite de la pestaña Análisis). Su código se conserva: poner true para recuperarlos.
const SHOW_LEGACY_CHARTS = false;

const CATEGORY_COLORS: Record<string, { color: string; icon: string }> = {
  'Alimentación': { color: '#10b981', icon: '🍽️' },
  'Restaurantes': { color: '#f59e0b', icon: '🍕' },
  'Transporte': { color: '#3b82f6', icon: '🚗' },
  'Ocio': { color: '#8b5cf6', icon: '🎉' },
  'Suministros': { color: '#06b6d4', icon: '💡' },
  'Compras': { color: '#ec4899', icon: '🛍️' },
  'Salud': { color: '#ef4444', icon: '🏥' },
  'Educación': { color: '#f97316', icon: '📚' },
  'Hogar': { color: '#14b8a6', icon: '🏠' },
  'Mascotas': { color: '#a855f7', icon: '🐾' },
  'Viajes': { color: '#0ea5e9', icon: '✈️' },
  'Seguros': { color: '#64748b', icon: '🛡️' },
  'Tecnología': { color: '#84cc16', icon: '💻' },
  'Otros': { color: '#9ca3af', icon: '📦' },
};

// Se lanza cuando el servidor responde 401: la sesión no existe o ha caducado.
// Fecha de calendario del ticket ('AAAA-MM-DD…' guardada en Neon) como fecha local, sin desplazarla por la
// zona horaria del dispositivo. null si la fecha no es válida: nunca se inventa ni se corrige.
const ticketDay = (date: string): Date | null => {
  const p = parseTicketDate(date);
  return p ? new Date(p.year, p.month - 1, p.day) : null;
};
const INVALID_DATE_GROUP = 'Fecha no válida';

class AuthError extends Error {
  constructor() { super('Sesión no válida'); this.name = 'AuthError'; }
}

type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated' | 'error';

export default function App() {
  // Sesión familiar (cookie HttpOnly gestionada por el servidor)
  const [authStatus, setAuthStatus] = useState<AuthStatus>('checking');
  const [sessionExpired, setSessionExpired] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  // Se aborta al cerrar sesión: ninguna respuesta pendiente puede volver a cargar datos.
  // Abortar no deshace operaciones que el servidor ya haya ejecutado; solo se ignora la respuesta.
  const requestsRef = useRef(new AbortController());

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [monthlyLimit, setMonthlyLimit] = useState<number>(() => {
    const saved = localStorage.getItem('gastosnap_limit');
    return saved ? Number(saved) : 1250;
  });
  const [isLoading, setIsLoading] = useState(true);
  
  // Gestión de Usuarios
  const [currentUser, setCurrentUser] = useState<string>(() => localStorage.getItem('gastosnap_user_name') || '');
  const [familyMembers, setFamilyMembers] = useState<string[]>(() => {
    const saved = localStorage.getItem('gastosnap_family');
    return saved ? JSON.parse(saved) : ['Juan Carlos', 'Itziar'];
  });
  const [showAddUser, setShowAddUser] = useState(false);
  const [newUserName, setNewUserName] = useState('');

  const [isProcessing, setIsProcessing] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [pendingExpense, setPendingExpense] = useState<ReceiptData | null>(null);
  // Importe tal como lo escribe el usuario; se convierte a número solo al pulsar Confirmar
  const [amountInput, setAmountInput] = useState('');
  const [formError, setFormError] = useState('');
  // Resultado de la lectura OCR mostrado en el formulario: fallo (imagen, lectura, servicio) o campos sin leer
  const [ocrNotice, setOcrNotice] = useState('');
  // Aviso de fecha dudosa de la lectura OCR: sigue visible aunque se cambie la fecha y bloquea Confirmar hasta
  // marcar «He revisado la fecha» sobre la fecha final (un cambio posterior de la fecha anula esa marca)
  const [dateReview, setDateReview] = useState<DateReview | null>(null);
  // Ticket guardado que se está editando; null = el formulario crea un ticket nuevo
  const [editingId, setEditingId] = useState<string | null>(null);
  // Aislamiento de operaciones (síncrono, no depende del ciclo de render):
  // - opRef: cada operación del formulario (foto, abrir edición, cancelar, guardar, cerrar sesión)
  //   incrementa el contador; una respuesta asíncrona solo se aplica si su operación sigue vigente.
  // - busyRef: OCR o guardado en curso. deletingRef: borrado en curso.
  const opRef = useRef(0);
  const busyRef = useRef(false);
  const deletingRef = useRef<string | null>(null);
  // Versión de la lista de tickets. Sube con cada carga iniciada y con cada cambio confirmado
  // (crear, editar, borrar, cerrar sesión). Una carga (GET) solo se aplica si al responder
  // la versión sigue siendo la suya: así una respuesta antigua no pisa un cambio ya confirmado
  // ni una carga más reciente.
  const listVersionRef = useRef(0);
  const [activeTab, setActiveTab] = useState<'dashboard' | 'analisis' | 'list' | 'ahorrar'>('dashboard');
  // F3: vista secundaria de Análisis. «General» es exactamente la vista anterior; «Categorías», la evolución por categorías.
  const [analysisView, setAnalysisView] = useState<'general' | 'categorias' | 'mayores' | 'aumentos'>('general');
  const [showPhotoMenu, setShowPhotoMenu] = useState(false);
  
  const [isEditingLimit, setIsEditingLimit] = useState(false);
  const [tempLimit, setTempLimit] = useState(monthlyLimit.toString());
  const [isSavingLimit, setIsSavingLimit] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterCategory, setFilterCategory] = useState('');
  const [filterUser, setFilterUser] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  // Llamadas a la API: ante un 401 se muestra la pantalla de acceso sin perder el estado de la app
  const isSilentError = (e: unknown) =>
    e instanceof AuthError || (e as { name?: string })?.name === 'AbortError';

  const apiFetch = async (input: string, init?: RequestInit) => {
    const res = await fetch(input, { ...init, credentials: 'same-origin', signal: requestsRef.current.signal });
    if (res.status === 401) {
      setSessionExpired(true);
      setAuthStatus('unauthenticated');
      throw new AuthError();
    }
    return res;
  };

  const checkSession = async () => {
    setAuthStatus('checking');
    try {
      const res = await fetch('/api/session', { credentials: 'same-origin' });
      if (res.ok) setAuthStatus('authenticated');
      else if (res.status === 401) setAuthStatus('unauthenticated');
      else setAuthStatus('error');
    } catch {
      setAuthStatus('error');
    }
  };

  useEffect(() => { checkSession(); }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput || isLoggingIn) return;
    setIsLoggingIn(true);
    setAuthError('');
    try {
      const res = await fetch('/api/session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput })
      });
      if (res.ok) {
        setPasswordInput('');
        setSessionExpired(false);
        setAuthStatus('authenticated');
      } else if (res.status === 401) {
        setAuthError('Contraseña incorrecta');
      } else if (res.status === 429) {
        setAuthError('Demasiados intentos. Espera unos minutos.');
      } else {
        setAuthError('No se puede acceder en este momento');
      }
    } catch {
      setAuthError('Error de conexión');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    setLogoutError('');

    // 1. Cortar peticiones en curso para que no reintroduzcan datos
    requestsRef.current.abort();
    requestsRef.current = new AbortController();

    // 2. Pedir el cierre al servidor
    let closed = false;
    try {
      const res = await fetch('/api/session', { method: 'DELETE', credentials: 'same-origin' });
      closed = res.ok;
    } catch { /* se verifica abajo */ }

    // 3. Sin confirmación: preguntar si la sesión sigue viva
    if (!closed) {
      try {
        const check = await fetch('/api/session', { credentials: 'same-origin' });
        closed = check.status === 401;
      } catch { /* sin conexión: no se puede confirmar */ }
    }

    setIsLoggingOut(false);
    if (!closed) {
      setLogoutError('No se ha podido cerrar la sesión. Comprueba la conexión e inténtalo de nuevo.');
      return;
    }

    // 4. Cierre confirmado: limpiar datos y borradores de este dispositivo
    listVersionRef.current++; // descarta cualquier carga pendiente
    setExpenses([]);
    opRef.current++; // invalida cualquier respuesta pendiente del formulario
    busyRef.current = false;
    deletingRef.current = null;
    setIsProcessing(false);
    setPendingExpense(null);
    setEditingId(null);
    if (previewImage) URL.revokeObjectURL(previewImage);
    setPreviewImage(null);
    setConfirmDeleteId(null);
    setIsEditingLimit(false);
    setSearchQuery(''); setFilterCategory(''); setFilterUser('');
    setCurrentUser('');
    localStorage.removeItem('gastosnap_user_name');
    setSessionExpired(false);
    setAuthStatus('unauthenticated');
  };

  useEffect(() => {
    if (!currentUser || authStatus !== 'authenticated') return;

    const loadData = async () => {
      const version = ++listVersionRef.current;
      try {
        setIsLoading(true);

        const ticketsRes = await apiFetch('/api/tickets');
        if (!ticketsRes.ok) throw new Error('Error cargando tickets');
        const tickets = await ticketsRes.json();

        // Si mientras tanto se confirmó un cambio o empezó otra carga, esta respuesta es antigua
        if (tickets && version === listVersionRef.current) {
          setExpenses(tickets.map((t: any) => ({
            id: t.id,
            merchant: t.description || '',
            amount: Number(t.amount),
            date: t.date,
            category: t.category || 'Otros',
            createdAt: t.created_at,
            userName: t.user_name || 'Principal',
            rawUserName: t.user_name ?? null
          })));
        }

        const settingsRes = await apiFetch('/api/settings');
        if (!settingsRes.ok) throw new Error('Error cargando límite mensual');
        const settings = await settingsRes.json();

        if (settings?.monthly_limit !== undefined) {
          const limit = Number(settings.monthly_limit);
          setMonthlyLimit(limit);
          localStorage.setItem('gastosnap_limit', limit.toString());
        }
      } catch (e) {
        if (!isSilentError(e)) console.error(e);
      } finally {
        setIsLoading(false);
      }
    };

    loadData();
  }, [currentUser, authStatus]);

  const handleSetUser = (name: string) => {
    setCurrentUser(name);
    localStorage.setItem('gastosnap_user_name', name);
  };

  const handleAddMember = () => {
    if (newUserName.trim() && familyMembers.length < 10) {
      const updated = [...familyMembers, newUserName.trim()];
      setFamilyMembers(updated);
      localStorage.setItem('gastosnap_family', JSON.stringify(updated));
      setNewUserName('');
      setShowAddUser(false);
    }
  };

  const handleExportExcel = () => {
    const dataToExport = expenses.map(e => ({
      'Usuario': e.userName,
      'Establecimiento': e.merchant,
      'Importe (€)': e.amount,
      'Fecha': e.date,
      'Categoría': e.category,
      'Fecha Registro': format(parseISO(e.createdAt), 'dd/MM/yyyy HH:mm')
    }));
    const worksheet = XLSX.utils.json_to_sheet(dataToExport);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Gastos");
    XLSX.writeFile(workbook, `IslaGasto_Export_${format(new Date(), 'yyyy-MM-dd')}.xlsx`);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setShowPhotoMenu(false);
    // No se mezcla con otra operación: OCR/guardado/borrado en curso o formulario ya abierto
    if (busyRef.current || deletingRef.current || pendingExpense) return;
    busyRef.current = true;
    const op = ++opRef.current;
    setEditingId(null); // una foto siempre crea un ticket nuevo, nunca actualiza uno guardado
    setIsProcessing(true);
    setPreviewImage(URL.createObjectURL(file));
    setFormError('');
    setOcrNotice('');
    setDateReview(null);
    // Formulario vacío para rellenar a mano tras un fallo: sin fecha (no se pone la de hoy en silencio)
    const openManualAfterFailure = (message: string) => {
      setPendingExpense({ merchant: '', amount: 0, date: '', category: 'Otros' });
      setAmountInput('');
      setOcrNotice(message);
    };
    let payload: Awaited<ReturnType<typeof prepareImage>>;
    try {
      // La foto se reduce aquí y la lee el servidor (/api/ocr); la clave de Gemini no está en el navegador
      payload = await prepareImage(file);
    } catch {
      if (op !== opRef.current) return;
      openManualAfterFailure(OCR_FAILURE_MESSAGES.image);
      if (op === opRef.current) { busyRef.current = false; setIsProcessing(false); }
      return;
    }
    try {
      if (op !== opRef.current) return;
      const res = await apiFetch('/api/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      // Un 504 de la plataforma puede no traer JSON: entonces se clasifica solo por el código HTTP
      const body: unknown = await res.json().catch(() => null);
      if (op !== opRef.current) return; // respuesta tardía de una operación ya sustituida
      if (!res.ok) {
        openManualAfterFailure(OCR_FAILURE_MESSAGES[classifyOcrFailure(res.status, (body as { code?: unknown } | null)?.code)]);
        return;
      }
      // Lectura parcial: lo que no se ha leído queda vacío (importe vacío, nunca 0; fecha vacía, nunca la de hoy)
      const reading = normalizeOcrResponse(body);
      setPendingExpense({ merchant: reading.merchant, amount: reading.amount ?? 0, date: reading.date, category: reading.category });
      setAmountInput(reading.amount !== null ? String(reading.amount).replace('.', ',') : '');
      setOcrNotice(ocrNoticeFor(reading));
      setDateReview(dateReviewFrom(reading));
    } catch (err) {
      if (op !== opRef.current) return;
      // Cierre de sesión en curso: no se abre ningún formulario
      if ((err as { name?: string })?.name === 'AbortError') return;
      // Sesión caducada: como antes, formulario vacío (la pantalla de acceso ya lo indica). Red caída: servicio.
      openManualAfterFailure(err instanceof AuthError ? '' : OCR_FAILURE_MESSAGES.service);
    } finally {
      if (op === opRef.current) { busyRef.current = false; setIsProcessing(false); }
    }
  };

  const handleConfirmExpense = async () => {
    if (!pendingExpense || busyRef.current) return; // evita doble envío
    // Importe > 0, fecha de calendario válida (vacía bloquea), aviso de fecha revisado y, en un ticket nuevo, usuario
    const check = validateDraft({
      amountInput,
      date: String(pendingExpense.date ?? ''),
      needsUser: !editingId && !currentUser,
      dateReview,
    });
    if ('error' in check) {
      setFormError(check.error);
      return;
    }
    const amount = check.amount;
    setFormError('');
    // Se fijan aquí el ticket destino y los datos: nada posterior puede cambiarlos
    const targetId = editingId;
    const draft = pendingExpense;
    busyRef.current = true;
    const op = ++opRef.current;
    setIsProcessing(true);
    try {
      if (targetId) {
        // Edición de un ticket guardado: solo se envían los cuatro campos editables
        const res = await apiFetch(`/api/tickets/${targetId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            description: draft.merchant,
            amount,
            date: draft.date,
            category: draft.category,
          })
        });
        if (op !== opRef.current) return;
        if (res.status === 404) {
          listVersionRef.current++;
          setExpenses(prev => prev.filter(x => x.id !== targetId));
          setPendingExpense(null); setEditingId(null);
          alert('Este ticket ya no existe (puede que se haya borrado desde otro dispositivo).');
          return;
        }
        if (!res.ok) throw new Error('Error al guardar');
        const data = await res.json();
        if (op !== opRef.current) return;
        if (data?.id !== targetId) throw new Error('Respuesta de otro ticket');
        listVersionRef.current++;
        setExpenses(prev => prev.map(x => x.id === targetId ? {
          ...x,
          merchant: data.description,
          amount: Number(data.amount),
          date: data.date,
          category: data.category,
        } : x));
        setPendingExpense(null); setEditingId(null);
        return;
      }

      const res = await apiFetch('/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          description: draft.merchant,
          amount,
          date: draft.date,
          category: draft.category,
          user_name: currentUser
        })
      });
      if (op !== opRef.current) return;
      if (!res.ok) throw new Error('Error al guardar');
      const data = await res.json();
      if (op !== opRef.current) return;
      listVersionRef.current++;
      setExpenses(prev => [{
        id: data.id,
        merchant: data.description,
        amount: Number(data.amount),
        date: data.date,
        category: data.category,
        createdAt: data.created_at,
        userName: data.user_name,
        rawUserName: data.user_name ?? null
      }, ...prev]);
      setPendingExpense(null); setPreviewImage(null);
    } catch (e) {
      if (op !== opRef.current) return;
      // Si la sesión ha caducado, el ticket pendiente se conserva y se muestra la pantalla de acceso
      if (!isSilentError(e)) alert('Error al guardar');
    } finally {
      if (op === opRef.current) { busyRef.current = false; setIsProcessing(false); }
    }
  };

  // Abre el formulario con los datos del ticket guardado. No guarda nada hasta pulsar «Guardar cambios».
  const startEditExpense = (e: Expense) => {
    // No se abre si hay otra operación en curso o ya hay un formulario abierto
    if (busyRef.current || deletingRef.current || pendingExpense) return;
    opRef.current++;
    setConfirmDeleteId(null);
    setPreviewImage(null);
    setFormError('');
    setOcrNotice('');
    setDateReview(null);
    setEditingId(e.id);
    setPendingExpense({
      merchant: e.merchant,
      amount: e.amount,
      date: String(e.date).slice(0, 10),
      category: e.category,
    });
    setAmountInput(String(e.amount).replace('.', ','));
  };

  // Alta manual: el mismo formulario vacío, sin foto ni Gemini. Solo se guarda al pulsar «Confirmar» (POST).
  const startManualExpense = () => {
    setShowPhotoMenu(false);
    // Sin usuario seleccionado, con otra operación en curso o con un formulario abierto no se abre
    if (!currentUser || busyRef.current || deletingRef.current || pendingExpense) return;
    opRef.current++; // invalida cualquier respuesta tardía de OCR
    setConfirmDeleteId(null);
    setEditingId(null); // siempre crea un ticket nuevo, nunca actualiza uno guardado
    if (previewImage) URL.revokeObjectURL(previewImage);
    setPreviewImage(null); // sin foto de un OCR anterior
    setFormError('');
    setOcrNotice('');
    setDateReview(null);
    setPendingExpense({ merchant: '', amount: 0, date: format(new Date(), 'yyyy-MM-dd'), category: 'Otros' });
    setAmountInput(''); // importe vacío, sin 0 automático
  };

  const cancelExpenseForm = () => {
    if (busyRef.current) return; // no se cancela a mitad de un guardado
    opRef.current++;
    setPendingExpense(null);
    setEditingId(null);
  };

  const handleDeleteExpense = async (id: string) => {
    // No se borra mientras hay un formulario abierto, un OCR/guardado o otro borrado en curso
    if (busyRef.current || deletingRef.current || pendingExpense) return;
    deletingRef.current = id;
    try {
      const res = await apiFetch(`/api/tickets/${id}`, { method: 'DELETE' });
      if (!res.ok) return;
      listVersionRef.current++;
      setExpenses(prev => prev.filter(e => e.id !== id));
      setConfirmDeleteId(null);
    } catch (e) {
      if (!isSilentError(e)) console.error(e);
    } finally {
      if (deletingRef.current === id) deletingRef.current = null;
    }
  };

  const handleSaveLimit = async () => {
    if (isSavingLimit) return;
    const newLimit = Number(tempLimit);
    if (!tempLimit.trim() || !Number.isFinite(newLimit) || newLimit <= 0) {
      alert('Introduce un importe mayor que 0');
      return;
    }

    setIsSavingLimit(true);
    try {
      const res = await apiFetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monthly_limit: newLimit })
      });
      if (!res.ok) throw new Error('Error guardando límite mensual');

      // Confirmado por el servidor: ahora sí se actualizan la pantalla y la caché local
      setMonthlyLimit(newLimit);
      localStorage.setItem('gastosnap_limit', newLimit.toString());
      setIsEditingLimit(false);
    } catch (e) {
      // Fallo, sesión caducada o petición cancelada: el editor sigue abierto con el importe pendiente
      if (!isSilentError(e)) {
        console.error(e);
        alert('No se ha podido guardar el límite. Inténtalo de nuevo.');
      }
    } finally {
      setIsSavingLimit(false);
    }
  };

  const currentMonth = new Date();
  const todayKey = format(currentMonth, 'yyyy-MM-dd');

  // Totales del dashboard con el motor F0: mismo criterio de mes (fecha de calendario) y sumas exactas en
  // céntimos que el resumen mensual. El mes actual incluye todo lo registrado con fecha de ese mes.
  const dashboard = useMemo(() => {
    try {
      const a = buildAnalytics(expenses.map(e => ({
        amount: e.amount, date: e.date, category: e.category, merchant: e.merchant, userName: e.rawUserName ?? null,
      })), currentMonth);
      const month = monthSummary(a, a.currentMonth);
      // Serie del gráfico antiguo de 6 meses: solo se calcula si ese gráfico se muestra
      const history = !SHOW_LEGACY_CHARTS ? [] : Array.from({ length: 6 }, (_, i) => {
        const key = addMonths(a.currentMonth, i - 5);
        const s = monthSummary(a, key);
        return {
          name: format(new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1), 'MMM', { locale: es }),
          // Total registrado del mes. Sin tickets → null (sin barra): no es un gasto de 0 € confirmado.
          total: s.status === 'con-registros' ? s.totalCents / 100 : null,
          isCurrent: key === a.currentMonth,
        };
      });
      return { ok: true as const, monthCents: month.totalCents, byCategory: month.byCategory, history, invalidCount: a.invalidCount };
    } catch (e) {
      console.error('[Dashboard]', e); // p. ej. AmountOverflowError: no se muestran cifras incorrectas
      return { ok: false as const, invalidCount: 0 };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenses, todayKey]);

  const limitCents = Math.round(monthlyLimit * 100);
  const totalCurrentMonth = dashboard.ok ? dashboard.monthCents / 100 : 0;
  const isOverLimit = dashboard.ok && dashboard.monthCents > limitCents;

  const historyData = dashboard.ok ? dashboard.history : [];

  const chartData = dashboard.ok && SHOW_LEGACY_CHARTS
    ? dashboard.byCategory.map(b => ({ name: b.key as string, value: b.cents / 100 }))
    : [];

  const gaugeMax = Math.max(monthlyLimit * 1.2, totalCurrentMonth);
  const gaugeData = [{ value: totalCurrentMonth }, { value: Math.max(0, gaugeMax - totalCurrentMonth) }];

  // De más reciente a más antiguo (fecha del ticket y, a igualdad, fecha de registro).
  // Se ordena aquí para que una edición de fecha se refleje al momento, sin recargar.
  // Las fechas no válidas van al final.
  const byDateDesc = (a: Expense, b: Expense) =>
    ((ticketDay(b.date)?.getTime() ?? -Infinity) - (ticketDay(a.date)?.getTime() ?? -Infinity)) ||
    ((Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));

  const filteredExpenses = expenses
    .filter(e => !filterCategory || e.category === filterCategory)
    .filter(e => !filterUser || e.userName === filterUser)
    .filter(e => !searchQuery ||
      e.merchant.toLowerCase().includes(searchQuery.toLowerCase()) ||
      e.category.toLowerCase().includes(searchQuery.toLowerCase())
    )
    .sort(byDateDesc);

  const groupedExpenses = filteredExpenses.reduce((acc, e) => {
    const day = ticketDay(e.date);
    const monthKey = day ? format(day, 'MMMM yyyy', { locale: es }) : INVALID_DATE_GROUP;
    if (!acc[monthKey]) acc[monthKey] = [];
    acc[monthKey].push(e);
    return acc;
  }, {} as Record<string, Expense[]>);

  // Aviso de tickets excluidos (fecha o importe no válidos), común a Dashboard y Análisis. Usa el recuento del
  // motor F0 ya calculado para el dashboard: no se recalcula ni se atribuye ningún importe a esos tickets.
  const invalidNotice = dashboard.invalidCount > 0 && (
    <p className="text-xs text-amber-700 bg-amber-50 rounded-xl px-4 py-3" role="status" data-testid="invalid">
      {dashboard.invalidCount === 1 ? '1 ticket no se incluye' : `${dashboard.invalidCount} tickets no se incluyen`} en los totales ni en los análisis por tener una fecha o un importe no válidos. Puedes revisarlo en Tickets.
    </p>
  );

  // Los grupos mensuales siguen el orden de filteredExpenses (más reciente primero)
  const groupKeys = Object.keys(groupedExpenses);

  // Lo que queda detrás de una ventana modal no recibe foco ni teclado (atributo inert).
  // El formulario activo y la pantalla de acceso nunca quedan inertes.
  const authBlocking = authStatus !== 'authenticated';
  const backgroundInert = authBlocking || showPhotoMenu || isProcessing || !!pendingExpense;

  return (
    <div className="min-h-screen bg-paper text-ink font-sans pb-24">
      <header inert={backgroundInert} className="bg-header sticky top-0 z-10">
        <div className="max-w-md mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 bg-white/10 rounded-lg flex items-center justify-center text-white">
              <Camera size={18} />
            </div>
            <h1 className="font-semibold text-lg tracking-tight text-white">Isla Gasto</h1>
          </div>
          {currentUser && (
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold text-white/75 uppercase bg-white/10 px-2 py-1 rounded border border-white/10">{currentUser}</span>
              <button onClick={() => { setCurrentUser(''); }} title="Cambiar perfil" aria-label="Cambiar perfil" className="p-3.5 -mr-1.5 text-white/70 hover:text-red-300 transition-colors"><LogOut size={16} /></button>
            </div>
          )}
        </div>
      </header>

      <main inert={backgroundInert} className="max-w-md mx-auto p-4 space-y-6">
        {!currentUser ? (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="bg-white p-8 rounded-3xl shadow-sm border border-line mt-10">
            <div className="text-center mb-8">
              <div className="w-16 h-16 bg-accent rounded-2xl flex items-center justify-center text-white mx-auto mb-4"><Camera size={32} /></div>
              <h2 className="text-2xl font-bold text-slate-800">¿Quién eres?</h2>
              <p className="text-slate-500 text-sm mt-2">Selecciona tu perfil para empezar</p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              {familyMembers.map(member => (
                <button 
                  key={member}
                  onClick={() => handleSetUser(member)} 
                  className="py-6 bg-accent-soft text-accent rounded-2xl font-bold border-2 border-accent/15 hover:border-accent/40 flex flex-col items-center gap-2"
                >
                  <span className="text-3xl">{member === 'Juan Carlos' ? '👨‍💼' : member === 'Itziar' ? '👩‍💼' : '👤'}</span> 
                  {member}
                </button>
              ))}
              {familyMembers.length < 10 && (
                <button 
                  onClick={() => setShowAddUser(true)}
                  className="py-6 bg-paper text-slate-500 rounded-2xl font-bold border-2 border-dashed border-line hover:bg-line/50 flex flex-col items-center gap-2"
                >
                  <UserPlus size={24} />
                  Nuevo
                </button>
              )}
            </div>

            <AnimatePresence>
              {showAddUser && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="mt-6 pt-6 border-t border-line overflow-hidden">
                  <input 
                    type="text" 
                    placeholder="Nombre del nuevo usuario..." 
                    value={newUserName}
                    onChange={e => setNewUserName(e.target.value)}
                    className="w-full p-4 bg-paper border border-line rounded-2xl text-center font-bold focus:outline-2 focus:outline-offset-2 focus:outline-accent mb-3" 
                  />
                  <div className="flex gap-2">
                    <button onClick={() => setShowAddUser(false)} className="flex-1 py-3 text-muted font-bold">Cancelar</button>
                    <button onClick={handleAddMember} className="flex-2 py-3 bg-accent text-white rounded-xl font-bold px-6">Agregar</button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <div className="mt-8 text-center">
              <button onClick={handleLogout} disabled={isLoggingOut} className="text-xs font-medium text-muted hover:text-red-500 underline underline-offset-2 disabled:opacity-50">
                {isLoggingOut ? 'Cerrando sesión…' : 'Cerrar sesión en este dispositivo'}
              </button>
              {logoutError && <p className="mt-2 text-xs font-bold text-red-600">{logoutError}</p>}
            </div>
          </motion.div>
        ) : activeTab === 'dashboard' ? (
          <div className="space-y-6">
            {invalidNotice}
            <div className="bg-white rounded-2xl p-6 shadow-sm border relative">
              <div className="flex justify-between mb-2">
                <div><p className="text-xs font-bold text-muted uppercase">Límite Mensual</p><h2 className="text-xl font-bold">{format(currentMonth, 'MMMM', { locale: es })}</h2></div>
                <button onClick={() => { setTempLimit(String(monthlyLimit)); setIsEditingLimit(true); }} className="p-2 bg-paper rounded-full text-muted"><Settings size={16} /></button>
              </div>
              <div className="h-48 w-full relative">
                <ResponsiveContainer><PieChart>
                  <Pie data={gaugeData} cx="50%" cy="100%" startAngle={180} endAngle={0} innerRadius={80} outerRadius={110} dataKey="value" stroke="none">
                    <Cell fill={isOverLimit ? '#E8898E' : '#5148C8'} /><Cell fill="#E6E3DD" />
                  </Pie>
                  <Pie data={[{v:1}]} cx="50%" cy="100%" startAngle={180-(monthlyLimit/gaugeMax)*180+2} endAngle={180-(monthlyLimit/gaugeMax)*180-2} innerRadius={75} outerRadius={115} dataKey="v" stroke="none">
                    <Cell fill="#952631" /> {/* MARCA ROJA MÁS ANCHA */}
                  </Pie>
                </PieChart></ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-end pb-4">
                  <span className="text-3xl font-bold">{dashboard.ok ? `${totalCurrentMonth.toFixed(0)}€` : '—'}</span>
                  <span className="text-xs text-muted">Límite: {monthlyLimit}€</span>
                </div>
              </div>
              {isOverLimit && <div className="mt-4 text-center text-[#B83B46] bg-red-50 py-2 rounded-full text-xs font-bold">¡Límite superado!</div>}
              {!dashboard.ok && <p className="mt-4 text-center text-xs text-slate-500" role="alert">No se pueden calcular los totales: hay importes fuera del rango que la aplicación puede sumar con exactitud.</p>}
              {isEditingLimit && (
                <div className="absolute inset-0 bg-white/95 flex flex-col items-center justify-center p-6 z-20">
                  <input type="number" value={tempLimit} onChange={e => setTempLimit(e.target.value)} className="text-3xl font-bold text-center border-b-2 border-accent w-32 mb-6 focus:outline-2 focus:outline-offset-2 focus:outline-accent" />
                  <div className="flex gap-4">
                    <button onClick={() => setIsEditingLimit(false)} disabled={isSavingLimit} className="px-4 py-2 text-muted disabled:opacity-50">Cancelar</button>
                    <button onClick={handleSaveLimit} disabled={isSavingLimit} className="px-6 py-2 bg-accent text-white rounded-full font-bold disabled:opacity-50">
                      {isSavingLimit ? 'Guardando…' : 'Guardar'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <MonthView tickets={expenses} monthlyLimit={monthlyLimit} categoryStyle={CATEGORY_COLORS} />

            {SHOW_LEGACY_CHARTS && (<>
            <div className="bg-white rounded-2xl p-6 shadow-sm border">
              <h2 className="font-bold mb-4">Por Categoría</h2>
              <div className="h-64"><ResponsiveContainer><PieChart>
                <Pie data={chartData} innerRadius={60} outerRadius={80} dataKey="value">
                  {chartData.map((e, i) => <Cell key={i} fill={CATEGORY_COLORS[e.name]?.color || '#9ca3af'} />)}
                </Pie>
                <Tooltip formatter={(v:number, n:string) => [`${v.toFixed(2)}€`, `${CATEGORY_COLORS[n]?.icon} ${n}`]} />
                <Legend formatter={v => `${CATEGORY_COLORS[v]?.icon} ${v}`} />
              </PieChart></ResponsiveContainer></div>
            </div>

            <div className="bg-white rounded-2xl p-6 shadow-sm border">
              <h2 className="font-bold mb-1">Histórico Mensual</h2>
              <p className="text-xs text-slate-400 mb-4" data-testid="history-note">
                Total registrado en cada mes; el mes actual incluye también los tickets con fecha posterior a hoy. Los meses sin tickets aparecen sin barra: no se sabe si no hubo gasto o no se registró. La línea roja es el límite actual, que puede no coincidir con el que había en meses anteriores.
              </p>
              <div className="h-64"><ResponsiveContainer><ComposedChart data={historyData} margin={{ top: 40, right: 30, left: 10, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize:10, fontWeight: 'bold'}} />
                <YAxis 
                  axisLine={false} 
                  tickLine={false} 
                  tick={{fontSize:10, fill: '#94a3b8'}} 
                  tickFormatter={(v) => `${v}€`}
                  domain={[0, Math.max(monthlyLimit * 1.2, ...historyData.map(d => (d.total ?? 0) + 200))]}
                />
                <Tooltip formatter={(v:number | null) => [v === null ? 'Sin registros' : `${v}€`, 'Gasto registrado']} />
                <Bar dataKey="total" fill="#e2e8f0" radius={[4,4,0,0]} barSize={30}>
                  {historyData.map((e, i) => <Cell key={i} fill={e.isCurrent ? '#6366f1' : '#cbd5e1'} />)}
                  <LabelList dataKey="total" position="top" formatter={(v:number | null) => (typeof v === 'number' ? `${v.toFixed(0)}€` : '—')} style={{ fontSize: '10px', fontWeight: 'bold', fill: '#64748b' }} />
                </Bar>
                <ReferenceLine 
                  y={monthlyLimit} 
                  stroke="#ef4444" 
                  strokeDasharray="4 4" 
                  strokeWidth={2}
                  label={{
                    value: `LÍMITE: ${monthlyLimit}€`, 
                    position: 'top', 
                    fill: '#ef4444', 
                    fontSize: 11, 
                    fontWeight: 'bold',
                    offset: 15
                  }} 
                />
              </ComposedChart></ResponsiveContainer></div>
            </div>
            </>)}
          </div>
        ) : activeTab === 'analisis' ? (
          // ANÁLISIS (R1): solo la tarjeta F2. Decisión del usuario para R2: el histórico de 12 meses usará
          // barras VERTICALES con una línea roja HORIZONTAL, claramente identificada, del límite mensual actual
          // (rechazadas las barras horizontales con marca vertical). Sin historial de límites: avisarlo.
          <div className="space-y-6">
            {invalidNotice}
            <div className="flex bg-white border border-line rounded-xl p-1" role="group" aria-label="Vista de análisis">
              {([['general', 'General', 'General'], ['categorias', 'Categorías', 'Categorías'], ['mayores', 'Mayores', 'Mayores gastos'], ['aumentos', 'Aumentos', 'Aumentos de gasto']] as const).map(([id, label, full]) => (
                <button
                  key={id}
                  onClick={() => setAnalysisView(id)}
                  aria-pressed={analysisView === id}
                  aria-label={full}
                  data-testid={`analysis-${id}`}
                  className={cn("flex-1 py-1.5 text-xs font-bold rounded-lg", analysisView === id ? "bg-accent-soft text-accent" : "text-muted")}
                >
                  {label}
                </button>
              ))}
            </div>
            {analysisView === 'general'
              ? <EvolutionView tickets={expenses} monthlyLimit={monthlyLimit} />
              : analysisView === 'categorias'
                ? <CategoryTrendView tickets={expenses} />
                : analysisView === 'mayores'
                  ? <TopSpendingView tickets={expenses} />
                  : <SpendingIncreasesView tickets={expenses} />}
          </div>
        ) : activeTab === 'ahorrar' ? (
          <SavingsView apiFetch={apiFetch} tickets={expenses} onAddReceipt={currentUser ? startManualExpense : undefined} />
        ) : (
          <div className="space-y-3">
            <div className="flex justify-between items-center">
              <h2 className="font-bold">Mis Tickets</h2>
              <button onClick={handleExportExcel} className="text-xs font-bold text-accent bg-accent-soft px-3 py-1.5 rounded-md flex items-center gap-1.5">
                <Download size={13}/>Excel
              </button>
            </div>

            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
              <input
                type="text"
                placeholder="Buscar comercio o categoría..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-9 py-2.5 bg-white border border-line rounded-xl text-sm focus:outline-2 focus:outline-offset-2 focus:outline-accent"
              />
              {searchQuery && (
                <button onClick={() => setSearchQuery('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-slate-600">
                  <X size={14} />
                </button>
              )}
            </div>

            <div className="flex gap-2">
              <select
                value={filterCategory}
                onChange={e => setFilterCategory(e.target.value)}
                className="flex-1 py-2 px-3 bg-white border border-line rounded-xl text-xs font-medium text-slate-600 focus:outline-2 focus:outline-offset-2 focus:outline-accent"
              >
                <option value="">Todas las categorías</option>
                {Object.keys(CATEGORY_COLORS).map(c => (
                  <option key={c} value={c}>{CATEGORY_COLORS[c].icon} {c}</option>
                ))}
              </select>
              <select
                value={filterUser}
                onChange={e => setFilterUser(e.target.value)}
                className="flex-1 py-2 px-3 bg-white border border-line rounded-xl text-xs font-medium text-slate-600 focus:outline-2 focus:outline-offset-2 focus:outline-accent"
              >
                <option value="">Todos los usuarios</option>
                {familyMembers.map(m => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>

            {expenses.length === 0 && !isLoading ? (
              <div className="text-center py-14">
                <p className="text-muted text-sm font-medium">Aún no hay gastos registrados</p>
                <p className="text-muted text-xs mt-1">Usa el botón + para añadir tu primer ticket</p>
              </div>
            ) : filteredExpenses.length === 0 ? (
              <div className="text-center py-14">
                <p className="text-muted text-sm font-medium">Sin resultados</p>
                <p className="text-muted text-xs mt-1">Prueba con otros filtros o términos de búsqueda</p>
              </div>
            ) : (
              <div className="space-y-5">
                {groupKeys.map(key => (
                  <div key={key}>
                    <div className="flex items-center justify-between mb-2 px-0.5">
                      <span className="text-xs font-bold text-muted uppercase tracking-wider">
                        {key.charAt(0).toUpperCase() + key.slice(1)}
                      </span>
                      <span className="text-xs font-bold text-slate-500">
                        {groupedExpenses[key].reduce((s, e) => s + e.amount, 0).toFixed(0)}€
                      </span>
                    </div>
                    <div className="space-y-2">
                      {groupedExpenses[key].map(e => (
                        <div key={e.id} className="bg-white rounded-xl border border-line overflow-hidden">
                          <div className="p-3.5 flex items-center gap-3">
                            <div
                              className="w-9 h-9 rounded-lg flex items-center justify-center text-base shrink-0"
                              style={{ backgroundColor: CATEGORY_COLORS[e.category]?.color + '18' }}
                            >
                              {CATEGORY_COLORS[e.category]?.icon}
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-semibold text-sm text-slate-800 truncate leading-tight">{e.merchant}</p>
                              <div className="flex items-center gap-1 mt-0.5">
                                <span className="text-[10px] text-muted">{(() => { const d = ticketDay(e.date); return d ? format(d, 'dd MMM', { locale: es }) : 'Fecha no válida'; })()}</span>
                                <span className="text-slate-300 text-[10px]">·</span>
                                <span className="text-[10px] text-muted">{e.category}</span>
                                <span className="text-slate-300 text-[10px]">·</span>
                                <span className="text-[10px] font-medium text-accent">{e.userName}</span>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-bold text-sm text-slate-800">{e.amount.toFixed(2)}€</span>
                              {confirmDeleteId === e.id ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    onClick={() => handleDeleteExpense(e.id)}
                                    className="text-[10px] font-bold text-white bg-red-500 px-2 py-1 rounded-lg leading-none"
                                  >
                                    Sí
                                  </button>
                                  <button
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-1 rounded-lg leading-none"
                                  >
                                    No
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <button
                                    onClick={() => startEditExpense(e)}
                                    title="Editar ticket"
                                    aria-label="Editar ticket"
                                    className="text-muted hover:text-accent transition-colors p-0.5"
                                  >
                                    <Pencil size={15} />
                                  </button>
                                  <button
                                    onClick={() => setConfirmDeleteId(e.id)}
                                    className="text-muted hover:text-[#B83B46] transition-colors p-0.5"
                                  >
                                    <Trash2 size={15} />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      <nav inert={backgroundInert} className="fixed bottom-0 inset-x-0 bg-white border-t border-line h-16 flex items-center z-30">
        {/* Dos mitades iguales alrededor del hueco central: el botón + sigue exactamente en el centro */}
        <div className="flex-1 flex items-center justify-around">
          <button onClick={() => setActiveTab('dashboard')} className={cn("flex flex-col items-center gap-1", activeTab==='dashboard' ? "text-accent" : "text-muted")}><PieChartIcon size={20}/><span className="text-[10px] font-bold">DASHBOARD</span></button>
          <button onClick={() => setActiveTab('analisis')} className={cn("flex flex-col items-center gap-1", activeTab==='analisis' ? "text-accent" : "text-muted")}><TrendingUp size={20}/><span className="text-[10px] font-bold">ANÁLISIS</span></button>
        </div>
        <div className="w-16 shrink-0"></div>
        <div className="flex-1 flex items-center justify-around">
          <button onClick={() => setActiveTab('list')} className={cn("flex flex-col items-center gap-1", activeTab==='list' ? "text-accent" : "text-muted")}><List size={20}/><span className="text-[10px] font-bold">TICKETS</span></button>
          <button onClick={() => setActiveTab('ahorrar')} className={cn("flex flex-col items-center gap-1", activeTab==='ahorrar' ? "text-accent" : "text-muted")}><Fuel size={20}/><span className="text-[10px] font-bold">AHORRAR</span></button>
        </div>
        <button onClick={() => setShowPhotoMenu(true)} className="absolute -top-6 left-1/2 -translate-x-1/2 w-14 h-14 bg-accent text-white rounded-full shadow-md flex items-center justify-center border-4 border-paper"><Plus size={28}/></button>
      </nav>

      {/* Menú de Opciones de Foto */}
      <AnimatePresence>
        {showPhotoMenu && (
          <div inert={authBlocking} className="fixed inset-0 bg-header/60 backdrop-blur-sm z-50 flex items-end justify-center p-4" onClick={() => setShowPhotoMenu(false)}>
            <motion.div initial={{ y: 100 }} animate={{ y: 0 }} exit={{ y: 100 }} className="bg-white w-full max-w-md rounded-t-3xl p-6 space-y-4" onClick={e => e.stopPropagation()}>
              <h3 className="font-bold text-center text-slate-800 mb-2">Añadir Ticket</h3>
              <button 
                onClick={() => cameraInputRef.current?.click()}
                className="w-full py-4 bg-accent text-white rounded-2xl font-bold flex items-center justify-center gap-3"
              >
                <Camera size={24} /> Hacer Foto
              </button>
              <button 
                onClick={() => galleryInputRef.current?.click()}
                className="w-full py-4 bg-slate-100 text-slate-700 rounded-2xl font-bold flex items-center justify-center gap-3"
              >
                <ImageIcon size={24} /> Subir de Galería
              </button>
              <button
                onClick={startManualExpense}
                disabled={!currentUser}
                className="w-full py-4 bg-slate-100 text-slate-700 rounded-2xl font-bold flex items-center justify-center gap-3 disabled:opacity-50"
              >
                <PenLine size={24} /> Añadir manualmente
              </button>
              <button onClick={() => setShowPhotoMenu(false)} className="w-full py-3 text-muted font-bold">Cancelar</button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <input type="file" ref={cameraInputRef} onChange={handleFileChange} accept="image/*" capture="environment" className="hidden" />
      <input type="file" ref={galleryInputRef} onChange={handleFileChange} accept="image/*" className="hidden" />

      <AnimatePresence>
        {(isProcessing || pendingExpense) && (
          <div inert={authBlocking} className="fixed inset-0 bg-header/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-3xl w-full max-w-sm overflow-hidden">
              {isProcessing ? (
                <div className="p-10 text-center space-y-4"><Loader2 className="w-12 h-12 text-accent animate-spin mx-auto" /><p className="font-bold">{editingId ? 'Guardando cambios...' : (pendingExpense && !previewImage) ? 'Guardando gasto...' : 'Analizando ticket...'}</p></div>
              ) : (
                <div className="p-6 space-y-4">
                  <div className="flex justify-between items-center"><h3 className="font-bold">{editingId ? 'Editar ticket' : previewImage ? 'Confirmar Ticket' : 'Nuevo gasto'}</h3><button onClick={cancelExpenseForm} aria-label="Cancelar"><X/></button></div>
                  {previewImage && <img src={previewImage} className="w-full h-32 object-cover rounded-xl" />}
                  {ocrNotice && <p role="status" className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">{ocrNotice}</p>}
                  <div className="space-y-3">
                    <input type="text" value={pendingExpense?.merchant} onChange={e => setPendingExpense({...pendingExpense!, merchant: e.target.value})} className="w-full p-3 bg-paper border rounded-xl font-bold focus:outline-2 focus:outline-offset-2 focus:outline-accent" placeholder="Comercio" />
                    <div className="flex gap-2">
                      <input type="text" inputMode="decimal" placeholder="Importe €" value={amountInput} onChange={e => { setAmountInput(e.target.value); setFormError(''); }} className="w-1/2 p-3 bg-paper border rounded-xl font-bold focus:outline-2 focus:outline-offset-2 focus:outline-accent" />
                      <input type="date" aria-label="Fecha" aria-invalid={!!dateReview && !dateReview.reviewed} value={pendingExpense?.date ?? ''} onChange={e => { setPendingExpense({...pendingExpense!, date: e.target.value}); setDateReview(dateReviewAfterEdit(dateReview)); setFormError(''); }} className={`w-1/2 p-3 bg-paper border rounded-xl font-bold focus:outline-2 focus:outline-offset-2 focus:outline-accent ${dateReview && !dateReview.reviewed ? 'border-amber-500 border-2' : ''}`} />
                    </div>
                    {dateReview && (
                      <div role="alert" className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-300 rounded-xl p-3 space-y-2">
                        {dateReview.warnings.map(w => <p key={w}>{dateWarningText(w, dateReview.raw)}</p>)}
                        {pendingExpense?.date && (
                          <label className="flex items-center gap-2 font-bold">
                            <input type="checkbox" checked={dateReview.reviewed} onChange={e => { setDateReview({ ...dateReview, reviewed: e.target.checked }); setFormError(''); }} />
                            He revisado la fecha
                          </label>
                        )}
                      </div>
                    )}
                    <select value={pendingExpense?.category} onChange={e => setPendingExpense({...pendingExpense!, category: e.target.value})} className="w-full p-3 bg-paper border rounded-xl font-bold focus:outline-2 focus:outline-offset-2 focus:outline-accent">
                      {Object.keys(CATEGORY_COLORS).map(c => <option key={c} value={c}>{CATEGORY_COLORS[c].icon} {c}</option>)}
                    </select>
                  </div>
                  {formError && <p className="text-xs font-bold text-red-600 text-center">{formError}</p>}
                  <button onClick={handleConfirmExpense} className="w-full py-4 bg-accent text-white rounded-xl font-bold flex items-center justify-center gap-2"><Check/> {editingId ? 'Guardar cambios' : 'Confirmar'}</button>
                </div>
              )}
            </div>
          </div>
        )}
      </AnimatePresence>

      {/* Acceso familiar: se superpone a todo sin desmontar el estado (p. ej. un ticket pendiente) */}
      {authStatus !== 'authenticated' && (
        <div className="fixed inset-0 z-[60] bg-paper flex items-center justify-center p-4">
          {authStatus === 'checking' ? (
            <Loader2 className="w-10 h-10 text-accent animate-spin" />
          ) : authStatus === 'error' ? (
            <div className="bg-white p-8 rounded-3xl shadow-sm border border-line w-full max-w-sm text-center space-y-4">
              <AlertCircle className="w-10 h-10 text-red-500 mx-auto" />
              <p className="font-bold text-slate-800">No se puede conectar</p>
              <button onClick={checkSession} className="w-full py-3 bg-accent text-white rounded-xl font-bold">Reintentar</button>
            </div>
          ) : (
            <form onSubmit={handleLogin} className="bg-white p-8 rounded-3xl shadow-sm border border-line w-full max-w-sm space-y-4">
              <div className="text-center">
                <div className="w-14 h-14 bg-accent rounded-2xl flex items-center justify-center text-white mx-auto mb-4"><Lock size={26} /></div>
                <h2 className="text-xl font-bold text-slate-800">Isla Gasto</h2>
                <p className="text-slate-500 text-sm mt-1">
                  {sessionExpired
                    ? 'La sesión ha caducado. Vuelve a entrar; no se pierde lo que estabas haciendo.'
                    : 'Introduce la contraseña familiar'}
                </p>
              </div>
              <input
                type="password"
                autoComplete="current-password"
                autoFocus
                value={passwordInput}
                onChange={e => setPasswordInput(e.target.value)}
                placeholder="Contraseña familiar"
                className="w-full p-4 bg-paper border border-line rounded-2xl text-center font-bold focus:outline-2 focus:outline-offset-2 focus:outline-accent"
              />
              {authError && <p className="text-center text-xs font-bold text-red-600">{authError}</p>}
              <button
                type="submit"
                disabled={!passwordInput || isLoggingIn}
                className="w-full py-4 bg-accent text-white rounded-xl font-bold flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {isLoggingIn ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Entrar'}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
