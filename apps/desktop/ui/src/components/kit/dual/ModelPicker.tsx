import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ampSkinFor } from '../../../lib/ampSkins';

export const filterModelOptions = (options: string[], query: string): string[] => {
  const search = query.trim().toLowerCase();
  if (!search) return options;
  return options.filter((option) => option.toLowerCase().includes(search));
};

export const ModelPicker = ({
  family,
  lane,
  label,
  value,
  options,
  tag,
  pending = false,
  onChange,
}: {
  family: 'amp' | 'cab';
  lane: 'A' | 'B';
  label: string;
  value: string;
  options: string[];
  tag?: string;
  pending?: boolean;
  onChange: (value: string) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const filtered = useMemo(() => filterModelOptions(options, query), [options, query]);
  const skin = family === 'amp' ? ampSkinFor(value) : null;
  const plural = label === 'IR' ? 'IRs' : 'models';

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelected(0);
  }, [open]);

  const choose = (option: string) => {
    onChange(option);
    setOpen(false);
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected((index) => Math.min(filtered.length - 1, index + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected((index) => Math.max(0, index - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setSelected(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setSelected(Math.max(0, filtered.length - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const option = filtered[selected];
      if (option) choose(option);
    }
    // Keep Radix's menu typeahead from swallowing the search text.
    event.stopPropagation();
  };

  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="model-picker__trigger"
          aria-label={`${label} for lane ${lane}`}
          title={value}
          disabled={pending}
        >
          {skin && (
            <span
              className={`model-picker__mark model-picker__mark--${skin.id}`}
              aria-hidden="true"
            >
              {skin.brand.slice(0, 1)}
            </span>
          )}
          <span className="model-picker__value">
            {value || `Choose ${label.toLowerCase()}`}
          </span>
          {tag && <span className="model-picker__tag">{tag}</span>}
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="model-picker__menu"
          sideOffset={6}
          align="start"
        >
          <div className="model-picker__search">
            <Search size={13} aria-hidden="true" />
            <input
              ref={inputRef}
              autoFocus
              value={query}
              placeholder={`Search ${plural}…`}
              aria-label={`Search ${plural}`}
              onChange={(event) => {
                setQuery(event.target.value);
                setSelected(0);
              }}
              onKeyDown={handleSearchKeyDown}
            />
          </div>
          <div className="model-picker__list">
            {filtered.map((option, index) => (
              <DropdownMenu.Item
                key={option}
                className="model-picker__option"
                data-search-active={index === selected ? 'true' : undefined}
                onSelect={() => choose(option)}
              >
                <span className="model-picker__option-name" title={option}>
                  {option}
                </span>
                {option === value && <Check size={13} aria-hidden="true" />}
              </DropdownMenu.Item>
            ))}
            {filtered.length === 0 && (
              <p className="model-picker__empty">
                {query.trim()
                  ? `No matches for “${query}”.`
                  : `No ${plural} loaded.`}
              </p>
            )}
          </div>
          <div className="model-picker__foot">{options.length} loaded</div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
};
