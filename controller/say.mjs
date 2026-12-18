// Terminal output: colored status lines + "press Enter" pause.

import { createInterface } from 'node:readline/promises';
import { styleText } from 'node:util';

export const say = {
  ok:     (msg) => console.log(styleText(['green', 'bold'], `✔ ${msg}`)),
  fail:   (msg) => console.log(styleText(['red', 'bold'], `✘ ${msg}`)),
  banner: (msg) => console.log(styleText(['cyan', 'bold'], msg)),
  dim:    (msg) => console.log(styleText('dim', msg)),
  bold:   (msg) => console.log(styleText('bold', msg)),
};

export async function waitForEnter() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  await rl.question(styleText('dim', '[Enter] next loop, Ctrl-C stop '));
  rl.close();
}
