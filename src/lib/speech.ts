/**
 * Web Speech API helpers for the chapter audio player.
 * Chrome silently kills utterances longer than ~15s, so chapter text is
 * split into short sentence chunks chained via onend.
 */

const MAX_CHUNK = 220;

/** Extract readable text from the chapter prose, skipping code/diagrams/tables. */
export function extractChapterText(root: HTMLElement): string[] {
  const clone = root.cloneNode(true) as HTMLElement;
  clone
    .querySelectorAll('pre, code, .mermaid-figure, table, nav, script, style, .audio-player')
    .forEach((el) => el.remove());
  const raw = clone.textContent ?? '';
  const normalized = raw.replace(/\s+/g, ' ').trim();
  return chunkText(normalized);
}

export function chunkText(text: string): string[] {
  const sentences = text.match(/[^.!?]+[.!?]+[\s"')\]]*|[^.!?]+$/g) ?? [text];
  const chunks: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (current && current.length + sentence.length > MAX_CHUNK) {
      chunks.push(current.trim());
      current = '';
    }
    if (sentence.length > MAX_CHUNK) {
      // very long sentence: split on commas/spaces
      for (const piece of splitLong(sentence)) chunks.push(piece.trim());
      continue;
    }
    current += sentence;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}

function splitLong(sentence: string): string[] {
  const out: string[] = [];
  let rest = sentence.trim();
  while (rest.length > MAX_CHUNK) {
    let cut = rest.lastIndexOf(',', MAX_CHUNK);
    if (cut < MAX_CHUNK * 0.4) cut = rest.lastIndexOf(' ', MAX_CHUNK);
    if (cut <= 0) cut = MAX_CHUNK;
    out.push(rest.slice(0, cut + 1));
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export interface SpeechController {
  play(): void;
  pause(): void;
  stop(): void;
  setRate(rate: number): void;
  setVoice(voiceURI: string | null): void;
}

export interface SpeechCallbacks {
  onChunk(index: number, total: number): void;
  onStateChange(state: 'idle' | 'playing' | 'paused'): void;
}

export function createSpeechController(
  chunks: string[],
  callbacks: SpeechCallbacks,
  initial: { rate: number; voiceURI: string | null }
): SpeechController {
  let index = 0;
  let rate = initial.rate;
  let voiceURI = initial.voiceURI;
  let state: 'idle' | 'playing' | 'paused' = 'idle';

  const synth = window.speechSynthesis;

  const setState = (s: typeof state) => {
    state = s;
    callbacks.onStateChange(s);
  };

  function voiceFor(uri: string | null): SpeechSynthesisVoice | null {
    if (!uri) return null;
    return synth.getVoices().find((v) => v.voiceURI === uri) ?? null;
  }

  function speakFrom(i: number) {
    if (i >= chunks.length) {
      index = 0;
      setState('idle');
      callbacks.onChunk(0, chunks.length);
      return;
    }
    index = i;
    callbacks.onChunk(i, chunks.length);
    const utterance = new SpeechSynthesisUtterance(chunks[i]);
    utterance.rate = rate;
    const voice = voiceFor(voiceURI);
    if (voice) utterance.voice = voice;
    utterance.onend = () => {
      if (state === 'playing') speakFrom(index + 1);
    };
    utterance.onerror = () => setState('idle');
    synth.speak(utterance);
  }

  const controller: SpeechController = {
    play() {
      if (state === 'paused') {
        synth.resume();
        setState('playing');
        return;
      }
      synth.cancel();
      setState('playing');
      speakFrom(index);
    },
    pause() {
      if (state !== 'playing') return;
      synth.pause();
      setState('paused');
    },
    stop() {
      synth.cancel();
      index = 0;
      setState('idle');
      callbacks.onChunk(0, chunks.length);
    },
    setRate(r) {
      rate = r;
      if (state === 'playing') {
        // restart current chunk at the new rate
        synth.cancel();
        speakFrom(index);
      }
    },
    setVoice(uri) {
      voiceURI = uri;
      if (state === 'playing') {
        synth.cancel();
        speakFrom(index);
      }
    },
  };

  // stop speech when leaving the page — otherwise it bleeds across navigations
  window.addEventListener('pagehide', () => synth.cancel());

  return controller;
}
