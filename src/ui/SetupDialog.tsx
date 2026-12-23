// First-run setup: choose where the boat data comes from and check that it can be read.
// Shown once; the same settings stay available in the Data tab on the right.
import { useStore } from '../store.ts';
import { SourceForm } from './SourceForm.tsx';

export const SETUP_KEY = 'sail-overlay:setup-done';

export function SetupDialog({ onClose }: { onClose: () => void }) {
  const info = useStore((s) => s.influxInfo);
  return (
    <div className="modal-bg">
      <div className="modal" style={{ width: 560 }}>
        <h2 style={{ marginTop: 0 }}>Welcome to Sail Overlay</h2>
        <div className="hint" style={{ marginTop: 0 }}>
          Sail Overlay puts your boat's data (speed, wind, heel, …) on top of your sailing videos. First, tell it where the
          data is: a Signal K server's InfluxDB database, a CSV or GPX file, or made-up demo data to try things out.
        </div>
        <div className="section" style={{ padding: '12px 0' }}>
          <SourceForm />
        </div>
        <div className="hint">
          Next: <b>+ Add videos</b> on the left. Clips are grouped by day; sync the camera clock once per day. DJI Action and GoPro
          (HERO9 and later) clips can sync automatically from the camera's own motion.
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
          <button onClick={onClose} title="Close this screen. You can choose a data source later in the Data tab.">Skip for now</button>
          <button className="primary" onClick={onClose} disabled={!info} title={info ? 'Start using Sail Overlay' : 'Test the connection first'}>{info ? 'Start' : 'Connect first'}</button>
        </div>
      </div>
    </div>
  );
}
