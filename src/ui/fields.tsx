import { useEffect, useState } from 'react';
import type { Channel } from '../core/types.ts';

export function Num({ value, onChange, step = 1, min, max, width }: { value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; width?: number }) {
  const [txt, setTxt] = useState(String(value));
  useEffect(() => { if (Number(txt) !== value) setTxt(String(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const inRange = (n: number) => (min === undefined || n >= min) && (max === undefined || n <= max);
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
  return (
    <input
      type="number" value={txt} step={step} min={min} max={max} style={width ? { width } : undefined}
      onChange={(e) => {
        setTxt(e.target.value);
        const n = Number(e.target.value);
        // Out-of-range values are only applied (clamped) when leaving the field, so typing "25" isn't cut off at "2".
        if (e.target.value !== '' && Number.isFinite(n) && inRange(n)) onChange(n);
      }}
      onBlur={() => {
        const n = Number(txt);
        if (txt === '' || !Number.isFinite(n)) { setTxt(String(value)); return; }
        if (!inRange(n)) { const c = clamp(n); setTxt(String(c)); onChange(c); }
      }}
    />
  );
}

export function Text({ value, onChange, placeholder, list }: { value: string; onChange: (v: string) => void; placeholder?: string; list?: string }) {
  return <input type="text" value={value} placeholder={placeholder} list={list} onChange={(e) => onChange(e.target.value)} />;
}

export function Check({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <span className="row" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      {label && <span>{label}</span>}
    </span>
  );
}

export function Select<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: (T | [T, string])[] }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => {
        const [v, l] = Array.isArray(o) ? o : [o, o];
        return <option key={v} value={v}>{l}</option>;
      })}
    </select>
  );
}

const isHex = (c: string) => /^#[0-9a-f]{6}$/i.test(c);
export function Color({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <span className="row" style={{ display: 'flex', gap: 6 }}>
      <input type="color" value={isHex(value) ? value : '#000000'} onChange={(e) => onChange(e.target.value)} />
      <input type="text" value={value} onChange={(e) => onChange(e.target.value)} />
    </span>
  );
}

export function ChannelSelect({ value, onChange, channels, allowNone }: { value: string; onChange: (v: string) => void; channels: Channel[]; allowNone?: boolean }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {allowNone && <option value="">— none —</option>}
      {!allowNone && !channels.some((c) => c.id === value) && <option value={value}>(missing channel)</option>}
      {channels.map((c) => <option key={c.id} value={c.id}>{c.label} · {c.path}{c.field !== 'value' ? '.' + c.field : ''}</option>)}
    </select>
  );
}
