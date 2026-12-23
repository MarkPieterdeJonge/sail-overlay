import { useState } from 'react';
import { SourceForm } from './SourceForm.tsx';
import type { InfluxInfo } from '../api';
import { defaultWidgets, DEFAULT_THEME, WIDGET_TYPES, withDefaultChannels } from '../core/defaults.ts';
import { align, distribute, matchSize, tidyGrid, type AlignHow, type Box } from '../core/layout.ts';
import type { Channel, ChannelKind, SparkOpts, Unit, Widget, WidgetType } from '../core/types.ts';
import { dataStore } from '../data.ts';
import { useStore } from '../store.ts';
import { ChannelSelect, Check, Color, Num, Select, Text } from './fields.tsx';
import { useDataVersion } from './helpers.ts';

type Tab = 'widgets' | 'channels' | 'style' | 'influx';

export function RightPanel() {
  const [tab, setTab] = useState<Tab>('widgets');
  return (
    <div className="side right">
      <div className="tabs">
        {([['widgets', 'Widgets', 'Add, place and edit the overlay widgets'], ['channels', 'Channels', 'Which data paths are loaded and how they are named'], ['style', 'Style', 'Colours, font and size of all widgets'], ['influx', 'Data', 'Data source: InfluxDB, files or demo data']] as [Tab, string, string][]).map(([t, l, tip]) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)} title={tip}>{l}</button>
        ))}
      </div>
      <div className="tabbody">
        {tab === 'widgets' && <WidgetsTab />}
        {tab === 'channels' && <ChannelsTab />}
        {tab === 'style' && <StyleTab />}
        {tab === 'influx' && <InfluxTab />}
      </div>
    </div>
  );
}

// ---------------- widgets ----------------
const typeLabel = (t: WidgetType) => WIDGET_TYPES.find((x) => x.type === t)?.label ?? t;
function widgetName(w: Widget, channels: Channel[]): string {
  if (w.name) return w.name;
  if ('label' in w && w.label) return w.label;
  if ('channel' in w) return channels.find((c) => c.id === w.channel)?.label ?? w.type;
  if (w.type === 'text') return w.text;
  return typeLabel(w.type);
}

function WidgetsTab() {
  const widgets = useStore((s) => s.project.widgets);
  const channels = useStore((s) => s.project.channels);
  const selId = useStore((s) => s.widgetId);
  const extraIds = useStore((s) => s.extraIds);
  const [addType, setAddType] = useState<WidgetType>('value');
  const st = useStore.getState();
  const sel = widgets.find((w) => w.id === selId);
  const multi = sel ? extraIds.length : 0;
  return (
    <>
      <div className="section">
        <h3>Add widget</h3>
        <div className="form" style={{ gridTemplateColumns: '1fr auto' }}>
          <Select<WidgetType> value={addType} onChange={setAddType} options={WIDGET_TYPES.map((t) => [t.type, t.label])} />
          <button className="primary" onClick={() => st.addWidget(addType)} title="Add a widget of the chosen type">Add</button>
        </div>
      </div>
      <div className="section">
        <h3>Layers <span className="grow" /><span style={{ textTransform: 'none' }}>top = drawn last</span></h3>
        <div className="wlist">
          {[...widgets].reverse().map((w) => (
            <div key={w.id} className={'witem' + (w.id === selId || extraIds.includes(w.id) ? ' sel' : '')} title="Shift / Ctrl+click to select several"
              onClick={(e) => (e.shiftKey || e.ctrlKey ? st.toggleWidget(w.id) : st.selectWidget(w.id))}>
              <input type="checkbox" checked={w.visible} title="Visible" onClick={(e) => e.stopPropagation()} onChange={(e) => st.patchWidget(w.id, { visible: e.target.checked })} />
              <span className="n">{widgetName(w, channels)}</span>
              <span className="t">{w.type}</span>
            </div>
          ))}
        </div>
      </div>
      {sel && <ArrangePanel />}
      {sel && multi > 0 && (
        <div className="section hint">
          {multi + 1} widgets selected: drag one to move them all, arrow keys nudge them, Delete removes them.
          Click one (without Shift) to edit it on its own.
          <div style={{ marginTop: 6 }}><button className="small" onClick={() => { for (const id of [selId!, ...extraIds]) st.removeWidget(id); }} title="Delete all selected widgets (Delete key)">Delete all {multi + 1}</button></div>
        </div>
      )}
      {sel && multi === 0 && (
        <div className="section">
          <h3><span className="grow">{typeLabel(sel.type)}</span>
            <button className="small" title="Move up" onClick={() => st.reorderWidget(sel.id, 1)}>↑</button>
            <button className="small" title="Move down" onClick={() => st.reorderWidget(sel.id, -1)}>↓</button>
            <button className="small" onClick={() => st.duplicateWidget(sel.id)} title="Make a copy of this widget">Duplicate</button>
            <button className="small" onClick={() => st.removeWidget(sel.id)} title="Delete this widget (Delete key)">Delete</button>
          </h3>
          <WidgetForm w={sel} channels={channels} />
        </div>
      )}
      {!sel && (
        <div className="section hint">
          Click a widget in the video to edit it. Drag to move; it snaps to the frame and to other widgets (pink guides).
          Drag a square on a side or corner to resize: Shift keeps the proportions, Ctrl resizes around the centre, Alt turns snapping off.
          Shift+click or drag a box over empty video to select several, Ctrl+A selects all.
        </div>
      )}
    </>
  );
}

/**
 * Align / distribute / match size. With one widget selected it aligns to the video frame (inside a small safe
 * margin); with several, to each other. Every button is one undo step.
 */
function ArrangePanel() {
  const widgets = useStore((s) => s.project.widgets);
  const selId = useStore((s) => s.widgetId);
  const extraIds = useStore((s) => s.extraIds);
  const ids = [selId, ...extraIds].filter((x): x is string => !!x);
  const sel = ids.map((id) => widgets.find((w) => w.id === id)).filter((w): w is Widget => !!w);
  if (!sel.length) return null;
  const apply = (boxes: Box[]) => useStore.getState().patchWidgets(Object.fromEntries(sel.map((w, i) => [w.id, { x: boxes[i].x, y: boxes[i].y, w: boxes[i].w, h: boxes[i].h }])));
  const n = sel.length;
  const to = n > 1 ? 'each other' : 'the frame';
  const A = (how: AlignHow, label: string, tip: string) => <button className="small" title={`${tip} (to ${to})`} onClick={() => apply(align(sel, how))}>{label}</button>;
  return (
    <div className="section">
      <h3>Arrange <span className="grow" /><span style={{ textTransform: 'none' }}>{n > 1 ? `${n} selected` : 'to the frame'}</span></h3>
      <div className="arrange">
        {A('left', '⇤ Left', 'Align left edges')}{A('hcenter', '↔ Centre', 'Centre horizontally')}{A('right', 'Right ⇥', 'Align right edges')}
        {A('top', '⤒ Top', 'Align top edges')}{A('vmiddle', '↕ Middle', 'Centre vertically')}{A('bottom', '⤓ Bottom', 'Align bottom edges')}
        <button className="small" disabled={n < 3} title="Equal horizontal gaps (3 or more widgets)" onClick={() => apply(distribute(sel, 'x'))}>Space ↔</button>
        <button className="small" disabled={n < 3} title="Equal vertical gaps (3 or more widgets)" onClick={() => apply(distribute(sel, 'y'))}>Space ↕</button>
        <button className="small" disabled={n < 2} title="Give all the size of the first one selected" onClick={() => apply(matchSize(sel, 'both'))}>Same size</button>
        <button className="small" disabled={n < 2} title="Give all the width of the first one selected" onClick={() => apply(matchSize(sel, 'w'))}>Same width</button>
        <button className="small" disabled={n < 2} title="Give all the height of the first one selected" onClick={() => apply(matchSize(sel, 'h'))}>Same height</button>
        <button className="small" disabled={n < 2} title="Line them up in a grid with equal gaps, keeping the area they cover"
          onClick={() => {
            const rows = new Set(sel.map((w) => Math.round(w.y * 20))).size;
            apply(tidyGrid(sel, Math.max(1, Math.ceil(n / Math.max(1, rows)))));
          }}>Tidy grid</button>
      </div>
    </div>
  );
}

/** Widgets that show sampled values and so can switch interpolation off. */
const INTERPOLATED: WidgetType[] = ['value', 'bar', 'graph', 'compass', 'wind', 'autopilot'];

function WidgetForm({ w, channels }: { w: Widget; channels: Channel[] }) {
  const p = (patch: Partial<Widget>) => useStore.getState().patchWidget(w.id, patch);
  const pct = (v: number) => Math.round(v * 10000) / 100;
  const chanPatch = (field: 'channel', id: string) => {
    // Follow the channel's label if the widget label was still the old channel's label.
    const old = channels.find((c) => c.id === (w as { channel?: string }).channel);
    const nu = channels.find((c) => c.id === id);
    const patch: Record<string, unknown> = { [field]: id };
    if ('label' in w && nu && (!w.label || w.label === old?.label)) patch.label = nu.label;
    p(patch as Partial<Widget>);
  };
  return (
    <div className="form">
      <label>Name</label><Text value={w.name ?? ''} placeholder="(automatic)" onChange={(v) => p({ name: v })} />
      <label>Position %</label>
      <div className="row"><Num value={pct(w.x)} step={0.25} onChange={(v) => p({ x: v / 100 })} /><Num value={pct(w.y)} step={0.25} onChange={(v) => p({ y: v / 100 })} /></div>
      <label>Size %</label>
      <div className="row"><Num value={pct(w.w)} step={0.25} onChange={(v) => p({ w: v / 100 })} /><Num value={pct(w.h)} step={0.25} onChange={(v) => p({ h: v / 100 })} /></div>
      {INTERPOLATED.includes(w.type) && (<>
        <label>Interpolate</label>
        <Check value={w.interpolate !== false} onChange={(v) => p({ interpolate: v })} label="blend between logged samples" />
      </>)}

      {w.type === 'autopilot' && (<>
        <label>State</label><ChannelSelect value={w.stateChannel} onChange={(v) => p({ stateChannel: v })} channels={channels} />
        <label>Target hdg</label><ChannelSelect value={w.headingChannel} onChange={(v) => p({ headingChannel: v })} channels={channels} allowNone />
        <label>Target wind</label><ChannelSelect value={w.windChannel} onChange={(v) => p({ windChannel: v })} channels={channels} allowNone />
        <label>Label</label><Text value={w.label} onChange={(v) => p({ label: v })} />
        <label>Font size</label><Num value={w.fontSize} onChange={(v) => p({ fontSize: v })} />
        <label>Standby</label><Check value={w.showStandby} onChange={(v) => p({ showStandby: v })} label="show while in standby" />
        <label>Colors</label>
        <div className="row"><Color value={w.autoColor} onChange={(v) => p({ autoColor: v })} /><Color value={w.windColor} onChange={(v) => p({ windColor: v })} /></div>
        <label />
        <div className="row"><Color value={w.otherColor} onChange={(v) => p({ otherColor: v })} /><Color value={w.standbyColor} onChange={(v) => p({ standbyColor: v })} /></div>
        <label />
        <span className="hint" style={{ margin: 0 }}>auto · wind / route · standby</span>
        <label>Background</label><Color value={w.background} onChange={(v) => p({ background: v })} />
      </>)}

      {w.type === 'value' && (<>
        <label>Channel</label><ChannelSelect value={w.channel} onChange={(v) => chanPatch('channel', v)} channels={channels} />
        <label>Label</label><Text value={w.label} onChange={(v) => p({ label: v })} />
        <label>Suffix</label><Text value={w.suffix} onChange={(v) => p({ suffix: v })} />
        <label>Decimals</label><Num value={w.decimals} min={0} max={4} onChange={(v) => p({ decimals: v })} />
        <label>Absolute</label><Check value={w.absolute} onChange={(v) => p({ absolute: v })} label="hide minus sign" />
        <label>Font size</label><Num value={w.fontSize} onChange={(v) => p({ fontSize: v })} />
        <label>Smoothing s</label><Num value={w.smoothing} step={0.1} min={0} onChange={(v) => p({ smoothing: v })} />
        <label>Updates /s</label><Num value={w.updateHz} step={1} min={0} onChange={(v) => p({ updateHz: v })} />
        <SparkForm o={w.spark} onChange={(spark) => p({ spark })} showHeight />
      </>)}

      {w.type === 'bar' && (<>
        <label>Channel</label><ChannelSelect value={w.channel} onChange={(v) => chanPatch('channel', v)} channels={channels} />
        <label>Label</label><Text value={w.label} onChange={(v) => p({ label: v })} />
        <label>Range</label><div className="row"><Num value={w.min} onChange={(v) => p({ min: v })} /><Num value={w.max} onChange={(v) => p({ max: v })} /></div>
        <label>Decimals</label><Num value={w.decimals} min={0} max={4} onChange={(v) => p({ decimals: v })} />
        <label>Suffix</label><Text value={w.suffix} onChange={(v) => p({ suffix: v })} />
        <label>Negative</label><div className="row"><Color value={w.negColor} onChange={(v) => p({ negColor: v })} /><Text value={w.negLabel} onChange={(v) => p({ negLabel: v })} /></div>
        <label>Positive</label><div className="row"><Color value={w.posColor} onChange={(v) => p({ posColor: v })} /><Text value={w.posLabel} onChange={(v) => p({ posLabel: v })} /></div>
        <label>Smoothing s</label><Num value={w.smoothing} step={0.1} min={0} onChange={(v) => p({ smoothing: v })} />
        <label>Invert</label><Check value={w.invert} onChange={(v) => p({ invert: v })} label="flip direction" />
      </>)}

      {w.type === 'graph' && (<>
        <label>Channel</label><ChannelSelect value={w.channel} onChange={(v) => chanPatch('channel', v)} channels={channels} />
        <label>Label</label><Text value={w.label} onChange={(v) => p({ label: v })} />
        <label>Value</label><div className="row"><Check value={w.showValue} onChange={(v) => p({ showValue: v })} /><Num value={w.decimals} min={0} max={4} onChange={(v) => p({ decimals: v })} /><Text value={w.suffix} onChange={(v) => p({ suffix: v })} /></div>
        <label>Grid</label><Check value={w.grid} onChange={(v) => p({ grid: v })} />
        <label>Background</label><Color value={w.background} onChange={(v) => p({ background: v })} />
        <label>Smoothing s</label><Num value={w.smoothing} step={0.1} min={0} onChange={(v) => p({ smoothing: v })} />
        <SparkForm o={w.spark} onChange={(spark) => p({ spark })} />
      </>)}

      {w.type === 'compass' && (<>
        <label>Channel</label><ChannelSelect value={w.channel} onChange={(v) => p({ channel: v })} channels={channels} />
        <label>Span °</label><Num value={w.span} min={20} max={360} onChange={(v) => p({ span: v })} />
        <label>Smoothing s</label><Num value={w.smoothing} step={0.1} min={0} onChange={(v) => p({ smoothing: v })} />
        <label>Background</label><Color value={w.background} onChange={(v) => p({ background: v })} />
      </>)}

      {w.type === 'wind' && (<>
        <label>AWA</label><ChannelSelect value={w.awaChannel} onChange={(v) => p({ awaChannel: v })} channels={channels} />
        <label>TWA</label><ChannelSelect value={w.twaChannel} onChange={(v) => p({ twaChannel: v })} channels={channels} allowNone />
        <label>AWS</label><ChannelSelect value={w.awsChannel} onChange={(v) => p({ awsChannel: v })} channels={channels} allowNone />
        <label>TWS</label><ChannelSelect value={w.twsChannel} onChange={(v) => p({ twsChannel: v })} channels={channels} allowNone />
        <label>AWA color</label><Color value={w.awaColor} onChange={(v) => p({ awaColor: v })} />
        <label>TWA color</label><Color value={w.twaColor} onChange={(v) => p({ twaColor: v })} />
        <label>Background</label><Color value={w.background} onChange={(v) => p({ background: v })} />
        <label>Smoothing s</label><Num value={w.smoothing} step={0.1} min={0} onChange={(v) => p({ smoothing: v })} />
      </>)}

      {w.type === 'map' && (<>
        <label>Latitude</label><ChannelSelect value={w.latChannel} onChange={(v) => p({ latChannel: v })} channels={channels} />
        <label>Longitude</label><ChannelSelect value={w.lonChannel} onChange={(v) => p({ lonChannel: v })} channels={channels} />
        <label>Heading</label><ChannelSelect value={w.headingChannel} onChange={(v) => p({ headingChannel: v })} channels={channels} allowNone />
        <label>Track</label><Color value={w.trackColor} onChange={(v) => p({ trackColor: v })} />
        <label>Sailed</label><Color value={w.pastColor} onChange={(v) => p({ pastColor: v })} />
        <label>Background</label><Color value={w.background} onChange={(v) => p({ background: v })} />
      </>)}

      {w.type === 'clock' && (<>
        <label>Time zone</label><Text value={w.timezone} list="tzlist" onChange={(v) => p({ timezone: v })} />
        <datalist id="tzlist"><option value="UTC" /><option value="Europe/Amsterdam" /><option value="Europe/London" /><option value={Intl.DateTimeFormat().resolvedOptions().timeZone} /></datalist>
        <label>Show</label><div className="row"><Check value={w.showDate} onChange={(v) => p({ showDate: v })} label="date" /><Check value={w.showZone} onChange={(v) => p({ showZone: v })} label="zone" /></div>
        <label>Font size</label><Num value={w.fontSize} onChange={(v) => p({ fontSize: v })} />
      </>)}

      {w.type === 'text' && (<>
        <label>Text</label><Text value={w.text} onChange={(v) => p({ text: v })} />
        <label>Font size</label><Num value={w.fontSize} onChange={(v) => p({ fontSize: v })} />
        <label>Color</label><Color value={w.color} onChange={(v) => p({ color: v })} />
        <label>Align</label><Select value={w.align} onChange={(v) => p({ align: v })} options={['left', 'center', 'right']} />
        <label>Bold</label><Check value={w.bold} onChange={(v) => p({ bold: v })} />
      </>)}

      {w.type === 'band' && (<>
        <label>Color</label><Color value={w.color} onChange={(v) => p({ color: v })} />
        <label>Opacity</label><Num value={w.opacity} step={0.05} min={0} max={1} onChange={(v) => p({ opacity: v })} />
        <label>Fade</label><Select value={w.fade} onChange={(v) => p({ fade: v })} options={[['none', 'none'], ['up', 'transparent at top'], ['down', 'transparent at bottom']]} />
        <label>Corner radius</label><Num value={w.radius} min={0} onChange={(v) => p({ radius: v })} />
      </>)}
    </div>
  );
}

function SparkForm({ o, onChange, showHeight }: { o: SparkOpts; onChange: (o: SparkOpts) => void; showHeight?: boolean }) {
  const s = (patch: Partial<SparkOpts>) => onChange({ ...o, ...patch });
  return (<>
    <h4>Sparkline</h4>
    <label>Show</label><Check value={o.enabled} onChange={(v) => s({ enabled: v })} />
    <label>History s</label><Num value={o.past} min={1} onChange={(v) => s({ past: v })} />
    <label>Ahead s</label><Num value={o.future} min={0} onChange={(v) => s({ future: v })} />
    <label>Line</label><div className="row"><Color value={o.color} onChange={(v) => s({ color: v })} /><Num value={o.width} step={0.2} min={0.5} onChange={(v) => s({ width: v })} /></div>
    <label>Fill</label><Check value={o.fill} onChange={(v) => s({ fill: v })} label="gradient under the line" />
    <label>Now dot</label><Check value={o.nowMarker} onChange={(v) => s({ nowMarker: v })} label="mark current value" />
    <label>Y range</label><Select value={o.range} onChange={(v) => s({ range: v })} options={[['auto', 'auto'], ['symmetric', 'symmetric around 0'], ['fixed', 'fixed']]} />
    {o.range === 'fixed' && (<><label>Min / max</label><div className="row"><Num value={o.min} onChange={(v) => s({ min: v })} /><Num value={o.max} onChange={(v) => s({ max: v })} /></div></>)}
    {showHeight && (<><label>Height</label><Num value={o.height} step={0.05} min={0.1} max={0.9} onChange={(v) => s({ height: v })} /></>)}
  </>);
}

// ---------------- channels ----------------
const UNITS: [Unit, string][] = [['none', 'as stored'], ['kn', 'knots (m/s)'], ['kmh', 'km/h (m/s)'], ['ms', 'm/s'], ['deg', 'degrees (rad)'], ['degC', '°C (K)'], ['pct', '% (ratio)'], ['m', 'm'], ['ft', 'feet (m)'], ['nm', 'NM (m)']];
const KINDS: [ChannelKind, string][] = [['linear', 'number'], ['angle', 'angle ±180'], ['bearing', 'bearing 0–360'], ['text', 'text (e.g. autopilot state)']];

function ChannelsTab() {
  const channels = useStore((s) => s.project.channels);
  const measurements = useStore((s) => s.influxInfo?.measurements ?? []);
  useDataVersion();
  const st = useStore.getState();
  return (
    <div className="section">
      <div className="hint" style={{ marginTop: 0 }}>Channels map Signal K paths to values widgets can show. Units are converted from Signal K SI units.</div>
      <datalist id="paths">{measurements.map((m) => <option key={m} value={m} />)}</datalist>
      {channels.map((c) => {
        const sources = dataStore.sources(c);
        return (
          <div className="chan" key={c.id}>
            <div className="form">
              <label>Label</label><div className="row"><Text value={c.label} onChange={(v) => st.patchChannel(c.id, { label: v })} /><button className="small" onClick={() => st.removeChannel(c.id)} title="Delete this channel">Delete</button></div>
              <label>Path</label><Text value={c.path} list="paths" onChange={(v) => st.patchChannel(c.id, { path: v })} />
              <label>Field</label><Text value={c.field} list="fields" onChange={(v) => st.patchChannel(c.id, { field: v })} />
              <label>Source</label>
              <select value={c.source ?? ''} onChange={(e) => st.patchChannel(c.id, { source: e.target.value || null })}>
                <option value="">auto (most data)</option>
                {c.source && !sources.some((s) => s.source === c.source) && <option value={c.source}>{c.source}</option>}
                {sources.map((s) => <option key={s.source} value={s.source}>{s.source} ({s.count} pts)</option>)}
              </select>
              <label>Unit</label><Select<Unit> value={c.unit} onChange={(v) => st.patchChannel(c.id, { unit: v })} options={UNITS} />
              <label>Type</label><Select<ChannelKind> value={c.kind} onChange={(v) => st.patchChannel(c.id, { kind: v })} options={KINDS} />
            </div>
          </div>
        );
      })}
      <datalist id="fields"><option value="value" /><option value="lat" /><option value="lon" /><option value="stringValue" /></datalist>
      <button onClick={() => st.addChannel()} title="Add a channel for another data path">+ Add channel</button>
    </div>
  );
}

// ---------------- style / templates ----------------
function StyleTab() {
  const theme = useStore((s) => s.project.theme);
  const st = useStore.getState();
  const t = (patch: Partial<typeof theme>) => st.update((p) => ({ ...p, theme: { ...p.theme, ...patch } }));
  const [msg, setMsg] = useState('');

  const saveTemplate = async () => {
    const file = await window.api.saveFileDialog({ title: 'Save layout template', defaultPath: 'layout.sailtemplate.json', filters: [{ name: 'Layout template', extensions: ['json'] }] });
    if (!file) return;
    const p = useStore.getState().project;
    await window.api.saveProject(file, JSON.stringify({ kind: 'sail-overlay-template', widgets: p.widgets, theme: p.theme, channels: p.channels }, null, 2));
    setMsg('Template saved.');
  };
  const loadTemplate = async () => {
    const r = await window.api.openProject();
    if (!r) return;
    try {
      const j = JSON.parse(r.json);
      const src = j.kind === 'sail-overlay-template' ? j : j.widgets ? j : null;
      if (!src) throw new Error('Not a template or project file');
      // Template channels win; channels the template doesn't know (e.g. added later, like autopilot) are kept.
      st.update((p) => {
        const tpl: Channel[] = src.channels ?? [];
        const ids = new Set(tpl.map((c) => c.id));
        return withDefaultChannels({ ...p, widgets: src.widgets, theme: src.theme ?? p.theme, channels: [...tpl, ...p.channels.filter((c) => !ids.has(c.id))] });
      });
      setMsg('Template loaded.');
    } catch (e) { setMsg((e as Error).message); }
  };

  return (
    <div className="section">
      <div className="form">
        <label>Font</label>
        <Select value={theme.font} onChange={(v) => t({ font: v })} options={[
          [DEFAULT_THEME.font, 'Inter'], ['"Segoe UI", sans-serif', 'Segoe UI'], ['Bahnschrift, sans-serif', 'Bahnschrift'], ['Arial, sans-serif', 'Arial'], ['Consolas, monospace', 'Consolas'],
        ]} />
        <label>Text</label><Color value={theme.textColor} onChange={(v) => t({ textColor: v })} />
        <label>Labels</label><Color value={theme.labelColor} onChange={(v) => t({ labelColor: v })} />
        <label>Accent</label><Color value={theme.accent} onChange={(v) => t({ accent: v })} />
        <label>Shadow</label><Num value={theme.shadow} min={0} max={30} onChange={(v) => t({ shadow: v })} />
      </div>
      <h3 style={{ marginTop: 16 }}>Layout templates</h3>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button onClick={saveTemplate} title="Save the widget layout to a file, to reuse in other projects">Save template…</button>
        <button onClick={loadTemplate} title="Replace the widgets with a saved layout">Load template…</button>
        <button title="Replace all widgets with the default layout" onClick={() => { if (confirm('Replace all widgets with the default layout?')) st.update((p) => ({ ...p, widgets: defaultWidgets() })); }}>Reset to default layout</button>
      </div>
      {msg && <div className="hint">{msg}</div>}
    </div>
  );
}

// ---------------- InfluxDB ----------------
function InfluxTab() {
  const cfg = useStore((s) => s.project.influx);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [days, setDays] = useState<{ day: string; count: number }[] | null>(null);
  useDataVersion();
  const loadDays = async () => {
    setBusy(true); setErr('');
    try { setDays((await window.api.influxDays(cfg, 'navigation.speedOverGround')).reverse()); } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  return (
    <div className="section">
      <SourceForm />
      <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
        <button onClick={loadDays} disabled={busy} title="List the days for which the data source has data">Days with data</button>
        <button title="Forget downloaded data, so it is fetched again from the source" onClick={async () => { await window.api.clearCache(); dataStore.reset(); }}>Clear data cache</button>
      </div>
      {dataStore.status === 'error' && <div className="err">{dataStore.error}</div>}
      {err && <div className="err">{err}</div>}
      {days && (
        <div style={{ marginTop: 8 }}>
          {days.map((d) => <div key={d.day} className="mono" style={{ display: 'flex', justifyContent: 'space-between' }}><span>{d.day}</span><span style={{ color: 'var(--muted)' }}>{d.count} pts</span></div>)}
        </div>
      )}
    </div>
  );
}