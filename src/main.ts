import './ui/style.css';
import { App, fatal } from './app';

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const ui = document.querySelector<HTMLElement>('#ui')!;

declare global {
  interface Window {
    /** Read-only figures about the current run, for the browser test and bug reports. */
    nightfall?: () => ReturnType<App['snapshot']>;
  }
}

function failed(error: unknown): void {
  console.error(error);
  fatal(ui, 'This browser cannot draw the game', 'Nightfall Touge needs WebGL 2. Turn on hardware acceleration in the browser settings, or try another browser.');
}

try {
  const app = new App(canvas, ui);
  window.nightfall = () => app.snapshot();
  app.start().catch(failed);
} catch (error) {
  failed(error);
}
