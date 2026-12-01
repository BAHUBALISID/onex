// Pixel-level verification of spike1.pdf: proves (a) text rendered (ink), (b) emoji rendered in COLOR.
import subprocess from 'node:child_process';
import fs from 'node:fs';

const out = '/tmp/render2';
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
subprocess.execSync(`pdftoppm -r 60 -png /tmp/spike1.pdf ${out}/page`, { stdio: 'inherit' });

const { execSync } = await import('node:child_process');
// Python analysis: colored pixel count (saturation) + ink ratio
const py = `
from PIL import Image
im = Image.open('${out}/page-1.png').convert('RGB')
w,h = im.size
px = im.load()
ink=0; colored=0; total=w*h
for y in range(h):
    for x in range(w):
        r,g,b = px[x,y]
        mx,mn = max(r,g,b), min(r,g,b)
        if mx < 200: ink += 1
        if mx-mn > 30: colored += 1
print('size', w, h, 'ink_ratio', round(ink/total,4), 'colored_ratio', round(colored/total,5))
`;
fs.writeFileSync('/tmp/analyze.py', py);
console.log(execSync('python3 /tmp/analyze.py').toString());
