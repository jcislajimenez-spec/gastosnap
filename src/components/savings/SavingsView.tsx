import { useState, type ComponentProps } from 'react';
import { cn } from '../../lib/utils';
import FuelSavingsView from './FuelSavingsView';
import ShoppingGuideView from './ShoppingGuideView';
import RecurringView from './RecurringView';
import LeisureView from './LeisureView';

type Section = 'combustible' | 'compras' | 'recurrentes' | 'restaurantes-ocio';

/**
 * AHORRAR: selector interno entre Combustible, Compras, Gastos recurrentes y Restaurantes y ocio (2 × 2: cuatro en fila no caben en móvil).
 * Combustible sigue montado (oculto) al cambiar de sección, para no perder su zona ni repetir consultas.
 */
type Props = ComponentProps<typeof FuelSavingsView> & ComponentProps<typeof RecurringView>;

export default function SavingsView({ apiFetch, tickets, onAddReceipt }: Props) {
  const [section, setSection] = useState<Section>('combustible');
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 bg-paper border border-line rounded-xl p-1" role="group" aria-label="Sección de Ahorrar">
        {([['combustible', 'Combustible'], ['compras', 'Compras'], ['recurrentes', 'Recurrentes'], ['restaurantes-ocio', 'Restaurantes y ocio']] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setSection(k)}
            aria-pressed={section === k}
            className={cn('py-2 rounded-lg text-sm font-bold', section === k ? 'bg-accent text-white' : 'text-muted')}
          >
            {label}
          </button>
        ))}
      </div>
      <div hidden={section !== 'combustible'}>
        <FuelSavingsView apiFetch={apiFetch} />
      </div>
      {section === 'compras' && <ShoppingGuideView apiFetch={apiFetch} />}
      {section === 'recurrentes' && <RecurringView tickets={tickets} onAddReceipt={onAddReceipt} />}
      {section === 'restaurantes-ocio' && <LeisureView tickets={tickets} />}
    </div>
  );
}
