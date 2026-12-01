import { ONEX, ONEXEngine, type LaunchOptions } from '../index.js';

export interface LazyEngineController {
  getEngine: () => Promise<ONEXEngine>;
  close: () => Promise<void>;
}

export function createLazyEngine(launchOptions: LaunchOptions = {}): LazyEngineController {
  let engine: ONEXEngine | null = null;
  let launching: Promise<ONEXEngine> | null = null;
  let closed = false;

  const getEngine = async (): Promise<ONEXEngine> => {
    if (closed) {
      throw new Error('Engine controller is closed');
    }
    if (engine) return engine;
    if (!launching) {
      launching = ONEX.launch(launchOptions)
        .then(async (eng) => {
          if (closed) {
            await eng.close().catch(() => undefined);
            throw new Error('Engine controller closed during launch');
          }
          engine = eng;
          return eng;
        })
        .catch((err) => {
          launching = null;
          throw err;
        });
    }
    return launching;
  };

  const close = async (): Promise<void> => {
    closed = true;
    const inflight = launching;
    launching = null;
    if (inflight) {
      await inflight.catch(() => undefined);
    }
    if (engine) {
      const target = engine;
      engine = null;
      await target.close().catch(() => undefined);
    }
  };

  return { getEngine, close };
}
