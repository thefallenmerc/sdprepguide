import { useEffect, useRef, useState } from 'preact/hooks';
import { $prefs } from '../../lib/progress-store';
import {
  extractChapterText,
  createSpeechController,
  type SpeechController,
} from '../../lib/speech';

const RATES = [0.75, 1, 1.25, 1.5, 2];

/** "Listen to this chapter" — Web Speech API, no audio files. */
export default function AudioPlayer() {
  const [supported, setSupported] = useState(true);
  const [state, setState] = useState<'idle' | 'playing' | 'paused'>('idle');
  const [chunk, setChunk] = useState(0);
  const [total, setTotal] = useState(0);
  const [rate, setRate] = useState(() => $prefs.get().speech.rate);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceURI, setVoiceURI] = useState<string | null>(() => $prefs.get().speech.voiceURI);
  const controllerRef = useRef<SpeechController | null>(null);

  useEffect(() => {
    if (!('speechSynthesis' in window)) {
      setSupported(false);
      return;
    }
    const loadVoices = () => {
      const all = window.speechSynthesis.getVoices();
      setVoices(all.filter((v) => v.lang.startsWith('en')));
    };
    loadVoices(); // voices load async in Chrome
    window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
      window.speechSynthesis.cancel();
    };
  }, []);

  function controller(): SpeechController | null {
    if (controllerRef.current) return controllerRef.current;
    const prose = document.querySelector<HTMLElement>('.chapter-prose');
    if (!prose) return null;
    const chunks = extractChapterText(prose);
    setTotal(chunks.length);
    controllerRef.current = createSpeechController(
      chunks,
      { onChunk: (i, t) => { setChunk(i); setTotal(t); }, onStateChange: setState },
      { rate, voiceURI }
    );
    return controllerRef.current;
  }

  if (!supported) return null;

  const pct = total > 0 ? Math.round((chunk / total) * 100) : 0;

  return (
    <div class="audio-player" data-state={state}>
      <button
        type="button"
        class="audio-toggle"
        aria-label={state === 'playing' ? 'Pause narration' : 'Listen to this chapter'}
        onClick={() => {
          const c = controller();
          if (!c) return;
          state === 'playing' ? c.pause() : c.play();
        }}
      >
        {state === 'playing' ? '❚❚' : '▶'}
      </button>
      <span class="audio-label">
        {state === 'idle' ? 'Listen' : `${pct}%`}
      </span>
      {state !== 'idle' && (
        <button
          type="button"
          class="audio-stop"
          aria-label="Stop narration"
          onClick={() => controllerRef.current?.stop()}
        >
          ■
        </button>
      )}
      <select
        class="audio-rate"
        aria-label="Narration speed"
        value={String(rate)}
        onChange={(e) => {
          const r = Number((e.target as HTMLSelectElement).value);
          setRate(r);
          controllerRef.current?.setRate(r);
          const prefs = $prefs.get();
          $prefs.set({ ...prefs, speech: { ...prefs.speech, rate: r } });
        }}
      >
        {RATES.map((r) => (
          <option value={String(r)}>{r}x</option>
        ))}
      </select>
      {voices.length > 0 && (
        <select
          class="audio-voice"
          aria-label="Narration voice"
          value={voiceURI ?? ''}
          onChange={(e) => {
            const uri = (e.target as HTMLSelectElement).value || null;
            setVoiceURI(uri);
            controllerRef.current?.setVoice(uri);
            const prefs = $prefs.get();
            $prefs.set({ ...prefs, speech: { ...prefs.speech, voiceURI: uri } });
          }}
        >
          <option value="">Default voice</option>
          {voices.map((v) => (
            <option value={v.voiceURI}>{v.name}</option>
          ))}
        </select>
      )}
    </div>
  );
}
