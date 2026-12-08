import { mount } from '../shared/mount';
import { seedPronunciations } from '../shared/pronunciation';
import { DEMOS } from './demos';
import { FRAMES } from './frames';

const params = new URLSearchParams(location.search);
const demo = params.get('demo');
const frame = params.get('frame') ?? '1a';

const SPOKEN = [
  'reckon',
  'head out',
  'grumpy',
  'stumble upon',
  'get by',
  'figure out',
  'wary',
  'bail on',
  'mess up',
  'hunch',
  'knack',
  'fed up',
  'wonder',
];

if (!demo) seedPronunciations(Object.fromEntries(SPOKEN.map((word) => [word, 'us' as const])));

document.documentElement.dataset.preview = 'true';
document.body.style.overflow = 'auto';
document.body.style.background = demo ? 'transparent' : '#f0eee6';

mount(<div style={{ display: 'inline-block' }}>{demo ? DEMOS[demo]?.() : FRAMES[frame]?.()}</div>);
