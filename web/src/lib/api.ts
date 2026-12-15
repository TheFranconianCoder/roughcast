import type { CompositionProject, Take, TakeProject } from './types';

const API = '/api/v1';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    let message = response.statusText;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // The body was not JSON; the status text is enough.
    }
    throw new Error(message || `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export interface CreateTakeInput {
  title?: string;
  source: string;
  mime: string;
  width: number;
  height: number;
  fps: number;
}

export interface CompleteTakeInput {
  mime: string;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
}

export interface CreateCompositionInput {
  title?: string;
  takeIds: string[];
}

export interface SaveCompositionInput {
  project: CompositionProject;
  width: number;
  height: number;
  durationMs: number;
}

export type ExportFormat = 'webm' | 'mp4';

export interface ExportMediaInput {
  format: ExportFormat;
  durationMs: number;
  quality: string;
  cuts?: Array<{ startMs: number; endMs: number }>;
  voiceover?: string;
  signal?: AbortSignal;
}

export interface SynthesizeVoiceInput {
  text: string;
  voice?: string;
  rate?: number;
}

export interface SynthesizedVoice {
  blob: Blob;
  key: string;
  durationMs: number;
}

export interface VoiceoverSegment {
  text: string;
  startMs: number;
  offsetMs?: number;
  key?: string;
  voice?: string;
  rate?: number;
  volume?: number;
}

export const api = {
  async listTakes(): Promise<{ takes: Take[] }> {
    return request('/takes');
  },
  async getTake(id: string): Promise<Take> {
    return request(`/takes/${encodeURIComponent(id)}`);
  },
  async createTake(input: CreateTakeInput): Promise<Take> {
    return request('/takes', { method: 'POST', body: JSON.stringify(input) });
  },
  async createComposition(input: CreateCompositionInput): Promise<Take> {
    return request('/compositions', { method: 'POST', body: JSON.stringify(input) });
  },
  async saveComposition(id: string, input: SaveCompositionInput): Promise<void> {
    await request(`/compositions/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  async uploadChunk(id: string, seq: number, chunk: Blob): Promise<void> {
    await request(`/takes/${encodeURIComponent(id)}/chunks/${seq}`, {
      method: 'PUT',
      body: chunk,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
  },
  async completeTake(id: string, input: CompleteTakeInput): Promise<Take> {
    return request(`/takes/${encodeURIComponent(id)}/complete`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  async finalizeTake(id: string): Promise<Take> {
    return request(`/takes/${encodeURIComponent(id)}/finalize`, { method: 'POST' });
  },
  async uploadPoster(id: string, poster: Blob): Promise<void> {
    await request(`/takes/${encodeURIComponent(id)}/poster`, {
      method: 'PUT',
      body: poster,
      headers: { 'Content-Type': poster.type || 'image/jpeg' },
    });
  },
  async updateTitle(id: string, title: string): Promise<Take> {
    return request(`/takes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  },
  async deleteTake(id: string): Promise<void> {
    await request(`/takes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async getProject(id: string): Promise<unknown> {
    return request(`/takes/${encodeURIComponent(id)}/project`);
  },
  async saveProject(id: string, project: TakeProject): Promise<void> {
    await request(`/takes/${encodeURIComponent(id)}/project`, {
      method: 'PUT',
      body: JSON.stringify(project),
    });
  },
  async getSystem(): Promise<Record<string, unknown>> {
    return request('/system');
  },
  async synthesizeVoice(input: SynthesizeVoiceInput, signal?: AbortSignal): Promise<SynthesizedVoice> {
    const response = await fetch(`${API}/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    });
    if (!response.ok) {
      let message = response.statusText;
      try {
        const body = (await response.json()) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // The body was not JSON; the status text is enough.
      }
      throw new Error(message || `Voice generation failed (${response.status})`);
    }
    return {
      blob: await response.blob(),
      key: response.headers.get('X-Roughcast-Voice-Key') ?? '',
      durationMs: Number(response.headers.get('X-Roughcast-Voice-Duration-Ms') ?? 0),
    };
  },
  async createVoiceover(
    segments: VoiceoverSegment[],
    signal?: AbortSignal,
  ): Promise<{ id: string; durationMs: number }> {
    return request('/voiceovers', {
      method: 'POST',
      body: JSON.stringify({ segments }),
      signal,
    });
  },
  async exportMedia(source: Blob, input: ExportMediaInput): Promise<Blob> {
    const params = new URLSearchParams({
      format: input.format,
      durationMs: String(Math.max(0, Math.round(input.durationMs))),
      quality: input.quality,
    });
    if (input.cuts?.length) {
      params.set(
        'cuts',
        input.cuts
          .map((cut) => `${Math.round(cut.startMs)}-${Math.round(cut.endMs)}`)
          .join(','),
      );
    }
    if (input.voiceover) params.set('voiceover', input.voiceover);
    const response = await fetch(`${API}/export?${params.toString()}`, {
      method: 'POST',
      body: source,
      headers: { 'Content-Type': source.type || 'video/webm' },
      signal: input.signal,
    });
    if (!response.ok) {
      let message = response.statusText;
      try {
        const body = (await response.json()) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // The body was not JSON; the status text is enough.
      }
      throw new Error(message || `Export failed (${response.status})`);
    }
    return await response.blob();
  },
};

export function takeMediaUrl(id: string): string {
  return `${API}/takes/${encodeURIComponent(id)}/media`;
}

export function voiceAudioUrl(key: string): string {
  return `${API}/tts/${encodeURIComponent(key)}`;
}

export function takePosterUrl(take: Pick<Take, 'id' | 'updatedAt'>): string {
  return `${API}/takes/${encodeURIComponent(take.id)}/poster?v=${encodeURIComponent(take.updatedAt)}`;
}
