// Project model. Everything here is plain JSON so it can be saved as a project file.

export type Unit = 'none' | 'kn' | 'kmh' | 'ms' | 'deg' | 'degC' | 'pct' | 'm' | 'ft' | 'nm';
/**
 * linear: plain number. angle: signed -180..180. bearing: 0..360. Angles interpolate across the wrap.
 * text: a string value such as an autopilot state; shown as-is, held until the next value.
 */
export type ChannelKind = 'linear' | 'angle' | 'bearing' | 'text';

export interface Channel {
  id: string;
  label: string; // short name shown on widgets, e.g. "SOG"
  path: string; // Signal K path = InfluxDB measurement, e.g. navigation.speedOverGround
  field: string; // usually "value"; navigation.position uses lat / lon
  source: string | null; // Signal K source (can0.2, ais.GP, …); null = the one with most data
  unit: Unit; // display unit; values are converted from Signal K SI units
  kind: ChannelKind;
}

/** Where the boat data comes from. Older projects have no kind: they are InfluxDB 1.x. */
export type SourceKind = 'influx1' | 'influx2' | 'file' | 'demo';

/** Data source settings (named after InfluxDB, the first source; also used for files and demo data). */
export interface InfluxConfig {
  kind?: SourceKind;
  url: string;
  db: string; // InfluxDB 1.x database, or InfluxDB 2.x bucket
  context: string; // Signal K vessel context, e.g. vessels.urn:mrn:imo:mmsi:123456789
  username?: string;
  password?: string; // InfluxDB 1.x password, or the InfluxDB 2.x API token (stored encrypted, never in project files)
  org?: string; // InfluxDB 2.x organization
  files?: string[]; // CSV / GPX files for kind 'file'
}

export type SourceConfig = InfluxConfig;

export type TimeSource = 'metadata' | 'filename' | 'srt';

export interface Clip {
  id: string;
  path: string;
  name: string;
  duration: number; // s
  fpsNum: number;
  fpsDen: number;
  width: number;
  height: number;
  codec: string;
  hasAudio: boolean;
  times: { metadata: string | null; filename: string | null; srt: string | null };
  proxyPath?: string | null;
  /**
   * Per-clip fine-tune (s) on top of the day offset, set by auto-sync. Cameras store the start time in whole
   * seconds, so clips of the same day can each be up to ~1 s off.
   */
  syncTrim?: number;
}

/** All clips recorded on one day share one sync setting. */
export interface DaySync {
  offset: number; // s, added to the camera time to get UTC data time
  timeSource: TimeSource; // which camera timestamp to trust
  timeRef: 'start' | 'end'; // does the metadata time mark the start or end of the recording
}

export interface Theme {
  font: string;
  textColor: string;
  labelColor: string;
  accent: string;
  shadow: number; // blur px at 1080p, 0 = off
}

export interface SparkOpts {
  enabled: boolean;
  past: number; // s of history shown
  future: number; // s after "now" (only possible in post-production!)
  color: string;
  width: number; // line width px at 1080p
  fill: boolean;
  range: 'auto' | 'symmetric' | 'fixed';
  min: number;
  max: number;
  height: number; // fraction of widget height
  nowMarker: boolean;
}

interface WidgetBase {
  id: string;
  type: WidgetType;
  name?: string;
  x: number; y: number; w: number; h: number; // fractions of the frame
  visible: boolean;
  interpolate?: boolean; // default true; false = show each logged value as-is until the next sample
}

export interface ValueWidget extends WidgetBase {
  type: 'value';
  channel: string;
  label: string;
  suffix: string; // " kn", " °", " %"
  decimals: number;
  absolute: boolean;
  fontSize: number; // px at 1080p
  smoothing: number; // s, trailing average
  updateHz: number; // how often the number changes
  spark: SparkOpts;
}

export interface BarWidget extends WidgetBase {
  type: 'bar';
  channel: string;
  label: string;
  min: number; max: number;
  decimals: number;
  suffix: string;
  negColor: string; posColor: string;
  negLabel: string; posLabel: string; // "P" / "S"
  smoothing: number;
  invert: boolean;
}

export interface GraphWidget extends WidgetBase {
  type: 'graph';
  channel: string;
  label: string;
  smoothing: number;
  spark: SparkOpts;
  grid: boolean;
  showValue: boolean;
  decimals: number;
  suffix: string;
  background: string;
}

export interface CompassWidget extends WidgetBase {
  type: 'compass';
  channel: string;
  span: number; // degrees visible across the tape
  smoothing: number;
  background: string;
}

export interface WindWidget extends WidgetBase {
  type: 'wind';
  awaChannel: string;
  twaChannel: string; // '' = none
  awsChannel: string;
  twsChannel: string;
  smoothing: number;
  awaColor: string;
  twaColor: string;
  background: string;
}

export interface ClockWidget extends WidgetBase {
  type: 'clock';
  timezone: string; // 'UTC' or an IANA zone like Europe/Amsterdam
  showDate: boolean;
  showZone: boolean;
  fontSize: number;
}

export interface TextWidget extends WidgetBase {
  type: 'text';
  text: string;
  fontSize: number;
  color: string;
  align: 'left' | 'center' | 'right';
  bold: boolean;
}

export interface BandWidget extends WidgetBase {
  type: 'band';
  color: string;
  opacity: number;
  fade: 'none' | 'up' | 'down';
  radius: number;
}

export interface MapWidget extends WidgetBase {
  type: 'map';
  latChannel: string;
  lonChannel: string;
  headingChannel: string;
  trackColor: string;
  pastColor: string;
  background: string;
}

export interface AutopilotWidget extends WidgetBase {
  type: 'autopilot';
  stateChannel: string; // text channel: standby / auto / wind / route …
  headingChannel: string; // target heading, shown in auto mode ('' = none)
  windChannel: string; // target wind angle, shown in wind mode ('' = none)
  label: string;
  fontSize: number; // px at 1080p
  showStandby: boolean; // false = hide the widget while the pilot is in standby
  standbyColor: string;
  autoColor: string;
  windColor: string;
  otherColor: string; // route / track / anything else
  background: string;
}

export type Widget = ValueWidget | BarWidget | GraphWidget | CompassWidget | WindWidget | ClockWidget | TextWidget | BandWidget | MapWidget | AutopilotWidget;
export type WidgetType = Widget['type'];

export interface Project {
  version: 1;
  influx: InfluxConfig;
  channels: Channel[];
  clips: Clip[];
  days: Record<string, DaySync>;
  widgets: Widget[];
  theme: Theme;
}

export interface Series {
  t: Float64Array; // ms epoch, ascending
  v: Float64Array; // display units
  kind: ChannelKind;
  step?: boolean; // true = hold values (no interpolation between samples)
}

export interface TextSeries {
  t: Float64Array; // ms epoch, ascending
  s: string[];
}
