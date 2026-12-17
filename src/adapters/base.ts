import type { Capabilities, ModeInfo, ModelInfo, ProviderId, ProviderStatus, SessionSettings } from '../shared/protocol';
import type { AdapterCache, AgentAdapter, Session, SessionHandlers, SessionOptions } from './types';

/** Lo común a todos los adaptadores: la caché de modelos, modos y efforts que publica cada herramienta. */
export abstract class BaseAdapter implements AgentAdapter {
  abstract readonly id: ProviderId;
  protected knownModels: ModelInfo[] = [];
  protected knownModes: ModeInfo[] = [];
  protected knownEfforts: string[] = [];

  abstract detect(): Promise<ProviderStatus>;
  abstract capabilities(model?: ModelInfo): Capabilities;
  abstract defaults(): Pick<SessionSettings, 'model' | 'effort' | 'mode'>;
  abstract start(opts: SessionOptions, handlers: SessionHandlers): Session;

  models(): ModelInfo[] {
    return this.knownModels;
  }
  modes(): ModeInfo[] {
    return this.knownModes;
  }
  restore(c: AdapterCache): void {
    if (c.models?.length) this.knownModels = c.models;
    if (c.modes?.length) this.knownModes = c.modes;
    if (c.efforts?.length) this.knownEfforts = c.efforts;
  }
  snapshot(): AdapterCache {
    return { models: this.knownModels, modes: this.knownModes, efforts: this.knownEfforts };
  }

  /** Envuelve los handlers para que lo que publique la sesión actualice la caché. */
  protected learn(h: SessionHandlers) {
    return {
      models: (m: ModelInfo[]) => {
        this.knownModels = m;
        h.optionsChanged?.();
      },
      modes: (m: ModeInfo[]) => {
        this.knownModes = m;
        h.optionsChanged?.();
      },
      efforts: (e: string[]) => {
        this.knownEfforts = e;
        h.optionsChanged?.();
      },
    };
  }
}

export type Learn = ReturnType<BaseAdapter['learn']>;

export function fmtReset(ms?: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
