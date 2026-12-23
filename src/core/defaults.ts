import type { Channel, Project, SparkOpts, Theme, Widget, WidgetType } from './types.ts';

export const uid = () => Math.random().toString(36).slice(2, 10);

export const SIGNALK_CHANNELS: Channel[] = [
  { id: 'awa', label: 'AWA', path: 'environment.wind.angleApparent', field: 'value', source: null, unit: 'deg', kind: 'angle' },
  { id: 'aws', label: 'AWS', path: 'environment.wind.speedApparent', field: 'value', source: null, unit: 'kn', kind: 'linear' },
  { id: 'twa', label: 'TWA', path: 'environment.wind.angleTrueWater', field: 'value', source: null, unit: 'deg', kind: 'angle' },
  { id: 'tws', label: 'TWS', path: 'environment.wind.speedTrue', field: 'value', source: null, unit: 'kn', kind: 'linear' },
  { id: 'twd', label: 'TWD', path: 'environment.wind.directionTrue', field: 'value', source: null, unit: 'deg', kind: 'bearing' },
  { id: 'sog', label: 'SOG', path: 'navigation.speedOverGround', field: 'value', source: null, unit: 'kn', kind: 'linear' },
  { id: 'stw', label: 'STW', path: 'navigation.speedThroughWater', field: 'value', source: null, unit: 'kn', kind: 'linear' },
  { id: 'hdg', label: 'Heading', path: 'navigation.headingTrue', field: 'value', source: null, unit: 'deg', kind: 'bearing' },
  { id: 'cog', label: 'COG', path: 'navigation.courseOverGroundTrue', field: 'value', source: null, unit: 'deg', kind: 'bearing' },
  { id: 'pitch', label: 'Pitch', path: 'navigation.attitude.pitch', field: 'value', source: null, unit: 'deg', kind: 'linear' },
  { id: 'roll', label: 'Roll', path: 'navigation.attitude.roll', field: 'value', source: null, unit: 'deg', kind: 'linear' },
  { id: 'rudder', label: 'Rudder', path: 'steering.rudderAngle', field: 'value', source: null, unit: 'deg', kind: 'linear' },
  { id: 'polar', label: 'Polar ratio', path: 'performance.polarSpeedRatio', field: 'value', source: null, unit: 'pct', kind: 'linear' },
  { id: 'vmg', label: 'VMG', path: 'performance.velocityMadeGood', field: 'value', source: null, unit: 'kn', kind: 'linear' },
  { id: 'depth', label: 'Depth', path: 'environment.depth.belowSurface', field: 'value', source: null, unit: 'm', kind: 'linear' },
  { id: 'lat', label: 'Lat', path: 'navigation.position', field: 'lat', source: null, unit: 'none', kind: 'linear' },
  { id: 'lon', label: 'Lon', path: 'navigation.position', field: 'lon', source: null, unit: 'none', kind: 'linear' },
  { id: 'ap_state', label: 'Autopilot', path: 'steering.autopilot.state', field: 'stringValue', source: null, unit: 'none', kind: 'text' },
  { id: 'ap_hdg', label: 'AP heading', path: 'steering.autopilot.target.headingMagnetic', field: 'value', source: null, unit: 'deg', kind: 'bearing' },
  { id: 'ap_awa', label: 'AP wind', path: 'steering.autopilot.target.windAngleApparent', field: 'value', source: null, unit: 'deg', kind: 'angle' },
];

/** Adds default channels that an older project doesn't have yet (matched by id), so new widgets work in it. */
export function withDefaultChannels(p: Project): Project {
  const have = new Set(p.channels.map((c) => c.id));
  const missing = SIGNALK_CHANNELS.filter((c) => !have.has(c.id));
  return missing.length ? { ...p, channels: [...p.channels, ...missing.map((c) => ({ ...c }))] } : p;
}

export const DEFAULT_THEME: Theme = {
  font: 'Inter, "Segoe UI", sans-serif',
  textColor: '#ffffff',
  labelColor: '#d8dde6',
  accent: '#7fdcff',
  shadow: 6,
};

export const spark = (o: Partial<SparkOpts> = {}): SparkOpts => ({
  enabled: true, past: 30, future: 0, color: '#7fdcff', width: 2.2, fill: false,
  range: 'auto', min: 0, max: 10, height: 0.4, nowMarker: false, ...o,
});

export function newWidget(type: WidgetType, channels: Channel[]): Widget {
  const ch = channels[0]?.id ?? '';
  const find = (id: string) => (channels.some((c) => c.id === id) ? id : ch);
  const base = { id: uid(), visible: true, x: 0.4, y: 0.4, w: 0.18, h: 0.12 };
  switch (type) {
    case 'value': return { ...base, type, channel: ch, label: channels[0]?.label ?? '', suffix: '', decimals: 1, absolute: false, fontSize: 62, smoothing: 0, updateHz: 4, spark: spark() };
    case 'bar': return { ...base, type, channel: find('rudder'), label: 'Rudder', min: -30, max: 30, decimals: 1, suffix: ' deg', negColor: '#ff5a3c', posColor: '#3ccf6e', negLabel: 'P', posLabel: 'S', smoothing: 0, invert: false };
    case 'graph': return { ...base, type, w: 0.3, h: 0.25, channel: ch, label: channels[0]?.label ?? '', smoothing: 0, spark: spark({ past: 60, height: 1, fill: true }), grid: true, showValue: true, decimals: 1, suffix: '', background: 'rgba(0,0,0,0.35)' };
    case 'compass': return { ...base, type, w: 0.3, h: 0.08, channel: find('hdg'), span: 90, smoothing: 0.5, background: 'rgba(0,0,0,0.35)' };
    case 'wind': return { ...base, type, w: 0.16, h: 0.28, awaChannel: find('awa'), twaChannel: find('twa'), awsChannel: find('aws'), twsChannel: find('tws'), smoothing: 0.5, awaColor: '#7fdcff', twaColor: '#ffd166', background: 'rgba(0,0,0,0.35)' };
    case 'clock': return { ...base, type, x: 0.005, y: 0.01, w: 0.12, h: 0.045, timezone: 'UTC', showDate: false, showZone: true, fontSize: 22 };
    case 'text': return { ...base, type, h: 0.06, text: 'Text', fontSize: 36, color: '#ffffff', align: 'left', bold: true };
    case 'band': return { ...base, type, x: 0, y: 0.7, w: 1, h: 0.3, color: '#000000', opacity: 0.45, fade: 'up', radius: 0 };
    case 'autopilot': return {
      ...base, type, x: 0.4, y: 0.02, w: 0.2, h: 0.07, stateChannel: find('ap_state'), headingChannel: find('ap_hdg'), windChannel: find('ap_awa'),
      label: 'Autopilot', fontSize: 34, showStandby: true, standbyColor: '#9aa3ad', autoColor: '#3ccf6e', windColor: '#7fdcff', otherColor: '#ffd166',
      background: 'rgba(0,0,0,0.35)',
    };
    case 'map': return { ...base, type, w: 0.2, h: 0.3, latChannel: find('lat'), lonChannel: find('lon'), headingChannel: find('hdg'), trackColor: 'rgba(255,255,255,0.35)', pastColor: '#7fdcff', background: 'rgba(0,0,0,0.35)' };
  }
}

/** Layout matching the example screenshot: a fading band with two rows of five instruments. */
export function defaultWidgets(): Widget[] {
  const cols = [0.012, 0.207, 0.402, 0.6, 0.797];
  const W = 0.18;
  const r1 = 0.755, r2 = 0.88, H = 0.115;
  const v = (channel: string, label: string, x: number, y: number, suffix: string, decimals: number, extra: Partial<Widget> = {}): Widget =>
    ({ ...(newWidget('value', []) as Widget), channel, label, suffix, decimals, x, y, w: W, h: H, ...extra } as Widget);
  return [
    { ...(newWidget('band', [])), name: 'Bottom band' } as Widget,
    { ...(newWidget('clock', [])) } as Widget,
    v('awa', 'AWA', cols[0], r1, ' °', 0, { absolute: true } as Partial<Widget>),
    v('sog', 'SOG', cols[1], r1, ' kn', 1),
    v('pitch', 'Pitch', cols[2], r1, ' °', 1),
    v('hdg', 'Heading', cols[3], r1, ' °', 0),
    v('polar', 'Polar ratio', cols[4], r1, ' %', 0),
    v('aws', 'AWS', cols[0], r2, ' kn', 1),
    v('stw', 'STW', cols[1], r2, ' kn', 1),
    v('roll', 'Roll', cols[2], r2, ' °', 1),
    { ...(newWidget('bar', [{ id: 'rudder' } as Channel])), x: cols[3], y: r2 - 0.015, w: W * 0.95, h: H + 0.01 } as Widget,
    v('tws', 'TWS', cols[4], r2, ' kn', 1),
  ];
}

export function newProject(): Project {
  return {
    version: 1,
    influx: { kind: 'influx1', url: 'http://localhost:8086', db: 'signalk', context: '' },
    channels: SIGNALK_CHANNELS.map((c) => ({ ...c })),
    clips: [],
    days: {},
    widgets: defaultWidgets(),
    theme: { ...DEFAULT_THEME },
  };
}

export const WIDGET_TYPES: { type: WidgetType; label: string }[] = [
  { type: 'value', label: 'Value + sparkline' },
  { type: 'bar', label: 'Center bar (rudder)' },
  { type: 'graph', label: 'Graph' },
  { type: 'compass', label: 'Compass tape' },
  { type: 'wind', label: 'Wind' },
  { type: 'map', label: 'Track map' },
  { type: 'autopilot', label: 'Autopilot status' },
  { type: 'clock', label: 'Clock' },
  { type: 'text', label: 'Text' },
  { type: 'band', label: 'Background band' },
];
