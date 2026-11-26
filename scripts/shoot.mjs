// Screenshot the running dev server: node scripts/shoot.mjs [name] [hash] [width] [height]
// Prints console errors, since a failed shader compile is otherwise a silent black square.
import { firefox } from 'playwright';

const [name = 'home', hash = '', width = '1440', height = '900'] = process.argv.slice(2);
const browser = await firefox.launch();
const page = await browser.newPage({ viewport: { width: +width, height: +height } });
page.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()));
page.on('pageerror', (e) => console.log('page error:', e.message));
await page.goto(`http://localhost:4323/${hash ? '#' + hash : ''}`, { waitUntil: 'networkidle' });
await page.waitForSelector('.star__canvas');
await page.waitForTimeout(900);
await page.screenshot({ path: `shots/${name}.png`, fullPage: process.argv.includes('--full') });
console.log(`shots/${name}.png`);
await browser.close();
