import type { CameraMotion } from './core/autosync';
import type { InfluxConfig } from './core/types';

export interface ProbeResult {
  path: string; name: string; duration: number; fpsNum: number; fpsDen: number; width: number; height: number;
  codec: string; pixFmt: string; hasAudio: boolean; size: number;
  times: { metadata: string | null; filename: string | null; srt: string | null };
}

export interface InfluxInfo {
  version: string | null; databases: string[]; measurements: string[]; contexts: string[]; selfContext: string | null;
}

export type RawBySource = Record<string, { t: number[]; v: (number | string)[] }>;

export type VideoCodec = 'libx264' | 'h264_nvenc' | 'hevc_nvenc' | 'h264_amf' | 'hevc_amf' | 'h264_qsv' | 'hevc_qsv';

/** Transparent overlay formats: ProRes 4444 .mov, VP9-with-alpha .webm, or a folder of PNG frames. */
export type OverlayFormat = 'prores' | 'webm' | 'png';

export interface ExportOptions {
  mode: 'overlay' | 'full';
  overlayFormat?: OverlayFormat;
  input: string; output: string;
  width: number; height: number; fpsNum: number; fpsDen: number;
  start: number; duration: number;
  codec?: VideoCodec;
  quality?: number;
  proresQ?: number;
  /** VP9 CRF for the .webm overlay (lower = better). */
  webmQ?: number;
  /** Raw RGBA frames are packW x packH; each region (x, y, w, h in the video) sits at row py of it. Missing: full frames. */
  regions?: { x: number; y: number; w: number; h: number; py: number }[];
  packW?: number; packH?: number;
  /** Frames arrive at half the clip's frame rate; each one is shown twice. */
  halfRate?: boolean;
}

declare global {
  interface Window {
    api: {
      probe(file: string): Promise<ProbeResult>;
      influxInfo(cfg: InfluxConfig): Promise<InfluxInfo>;
      /** Saves the InfluxDB password encrypted for this Windows user ('' removes it). */
      passwordSet(url: string, user: string, password: string): Promise<boolean>;
      passwordHas(url: string, user: string): Promise<boolean>;
      influxDays(cfg: InfluxConfig, measurement: string): Promise<{ day: string; count: number }[]>;
      influxSeries(cfg: InfluxConfig, req: { path: string; field: string; start: number; end: number }): Promise<{ bySource: RawBySource }>;
      clearCache(): Promise<boolean>;
      makeProxy(file: string): Promise<string>;
      onProxyProgress(cb: (d: { file: string; progress: number }) => void): () => void;
      cameraMotion(file: string): Promise<CameraMotion | null>;
      onMotionProgress(cb: (d: { file: string; progress: number }) => void): () => void;
      openVideos(): Promise<string[]>;
      openDataFiles(): Promise<string[]>;
      saveFileDialog(opts: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>;
      saveProject(file: string, json: string): Promise<string>;
      saveText(file: string, text: string): Promise<string>;
      openProject(): Promise<{ path: string; json: string } | null>;
      showItem(p: string): Promise<void>;
      fileExists(p: string): Promise<boolean>;
      exportEncoders(): Promise<VideoCodec[]>;
      exportStart(o: ExportOptions): Promise<number>;
      exportFrame(id: number, buf: ArrayBuffer): Promise<boolean>;
      exportFinish(id: number): Promise<{ ok: boolean; log: string }>;
      exportCancel(id: number): Promise<void>;
    };
  }
}
