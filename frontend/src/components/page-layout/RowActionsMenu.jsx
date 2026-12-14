import { useRef } from 'react';
import { ChevronDown } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu';
import { rowButtonClass } from './tokens';

export default function RowActionsMenu({ label, record, dir, items, note }) {
  const trigger = useRef(null);
  const openedDialog = useRef(false);

  return <DropdownMenu dir={dir} modal={false} onOpenChange={open => { if (open) openedDialog.current = false; }}>
    <DropdownMenuTrigger asChild>
      <button type="button" ref={trigger} aria-label={`${label}: ${record}`}
        className={`${rowButtonClass} border border-border bg-card px-2.5 text-xs hover:border-slate-300 data-[state=open]:bg-slate-100`}>
        {label}<ChevronDown aria-hidden="true" className="!h-3.5 !w-3.5 text-slate-500" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" dir={dir} sideOffset={6} collisionPadding={12} className="w-56 max-w-[calc(100vw-1.5rem)]"
      onCloseAutoFocus={event => { if (openedDialog.current) event.preventDefault(); }}>
      {note && <p className="border-b border-border px-2 py-2 text-xs text-slate-600">{note}</p>}
      {items.map(({ id, label: itemLabel, icon: Icon, disabled, destructive, onSelect }) =>
        <DropdownMenuItem key={id} disabled={disabled}
          className={`min-h-9 whitespace-normal ${destructive ? 'text-red-700 focus:bg-red-50 focus:text-red-800' : ''}`}
          onSelect={() => { openedDialog.current = true; onSelect(trigger.current); }}>
          {Icon && <Icon aria-hidden="true" />}{itemLabel}
        </DropdownMenuItem>
      )}
    </DropdownMenuContent>
  </DropdownMenu>;
}
