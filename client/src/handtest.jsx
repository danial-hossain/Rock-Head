// dev page: /handtest.html?g=rps&p=R,S&t=2  (t = frozen seconds into the reveal, -1 = waiting)
import { createRoot } from 'react-dom/client';
import HandsScene from './Hands.jsx';
const q = new URLSearchParams(location.search);
const gmode = q.get('g') || 'cricket';
const picks = (q.get('p') || '2,3').split(',').map((v) => (gmode === 'rps' ? v : Number(v)));
const t = Number(q.get('t') ?? 2);
const anim = { current: t < 0 ? { mode: 'idle', gmode } : { mode: 'reveal', gmode, picks, start: performance.now() - t * 1000, impacted: true, pumps: 3 } };
if (t >= 0) { const tick = () => { anim.current.start = performance.now() - t * 1000; requestAnimationFrame(tick); }; tick(); }
createRoot(document.getElementById('r')).render(<HandsScene anim={anim} onImpact={() => {}} />);
