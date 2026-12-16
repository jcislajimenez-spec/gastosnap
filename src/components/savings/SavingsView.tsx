import { useState, type ComponentProps } from 'react';
import { cn } from '../../lib/utils';
import FuelSavingsView from './FuelSavingsView';
import ShoppingGuideView from './ShoppingGuideView';
import RecurringView from './RecurringView';

type Section = 'combustible' | 'compras' | 'recurrentes';

/**
 * AHORRAR: selector interno entre Combustible, Compras y Gastos recurrentes.
 * Combustible sigue montado (oculto) al cambiar de sección, para no perder su zona ni repetir consultas.
 */
type Props = ComponentProps<typeof FuelSavingsView> & ComponentProps<typeof RecurringView>;

export default function SavingsView({ apiFetch, tickets, onAddReceipt }: Props) {
  const [section, setSection] = useState<Section>('combustible');
  return (
    <div className="space-y-4">
      <div className="flex bg-paper border border-line rounded-xl p-1" role="group" aria-label="Sección de Ahorrar">
        {([['combustible', 'Combustible'], ['compras', 'Compras'], ['recurrentes', 'Recurrentes']] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setSection(k)}
            aria-pressed={section === k}
            className={cn('flex-1 py-2 rounded-lg text-sm font-bold', section === k ? 'bg-accent text-white' : 'text-muted')}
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
    </div>
  );
}
