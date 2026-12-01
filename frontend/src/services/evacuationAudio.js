/**
 * DisasterRadar.ai - Tactical Evacuation Audio & Speech Engine
 * Provides:
 * 1. Web Speech API turn-by-turn voice guidance for hands-free navigation.
 * 2. Web Audio API acoustic emergency rescue siren / beacon (3.2 kHz pulsed frequency)
 *    for alerting swift-water rescue teams & drones in zero-visibility conditions.
 * 3. Maneuver alert chimes.
 */

let sirenAudioContext = null;
let sirenOscillator = null;
let sirenGainNode = null;
let sirenInterval = null;

/**
 * Speaks turn-by-turn instructions using browser speech synthesis.
 */
export function speakNavigationInstruction(text, voiceLang = 'en-US') {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel(); // Stop overlapping speeches
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.0;
    utterance.pitch = 1.05;
    utterance.volume = 1.0;
    utterance.lang = voiceLang;

    // Pick a high-quality natural voice if available
    const voices = window.speechSynthesis.getVoices();
    const naturalVoice = voices.find(v => v.lang.startsWith(voiceLang.slice(0, 2)) && (v.name.includes('Natural') || v.name.includes('Google') || v.name.includes('Enhanced')));
    if (naturalVoice) utterance.voice = naturalVoice;

    window.speechSynthesis.speak(utterance);
  } catch (err) {
    console.warn('Speech synthesis error:', err);
  }
}

/**
 * Plays a discrete navigation alert chime before upcoming maneuvers.
 */
export function playNavigationChime() {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime); // A5
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.12); // E6

    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.28);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch (e) {
    // Audio context may require user interaction gesture
  }
}

/**
 * Starts a 3.2 kHz alternating high-penetration acoustic distress siren.
 * Designed to cut through torrential rain, thunder, and wind for swift-water rescue detection.
 */
export function startAcousticRescueSiren() {
  if (typeof window === 'undefined') return false;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    if (!sirenAudioContext || sirenAudioContext.state === 'closed') {
      sirenAudioContext = new AudioCtx();
    }
    if (sirenAudioContext.state === 'suspended') {
      sirenAudioContext.resume();
    }

    if (sirenOscillator) {
      stopAcousticRescueSiren();
    }

    sirenOscillator = sirenAudioContext.createOscillator();
    sirenGainNode = sirenAudioContext.createGain();

    sirenOscillator.type = 'sawtooth';
    sirenGainNode.gain.setValueAtTime(0.4, sirenAudioContext.currentTime);

    sirenOscillator.connect(sirenGainNode);
    sirenGainNode.connect(sirenAudioContext.destination);

    let high = true;
    sirenOscillator.frequency.setValueAtTime(3200, sirenAudioContext.currentTime);

    // Modulate between 3.2 kHz and 1.8 kHz (international maritime distress acoustic band)
    sirenInterval = setInterval(() => {
      if (!sirenAudioContext || !sirenOscillator) return;
      const freq = high ? 1800 : 3200;
      sirenOscillator.frequency.setTargetAtTime(freq, sirenAudioContext.currentTime, 0.08);
      high = !high;
    }, 450);

    sirenOscillator.start();
    return true;
  } catch (err) {
    console.warn('Acoustic distress siren failed to activate:', err);
    return false;
  }
}

/**
 * Stops the acoustic distress siren.
 */
export function stopAcousticRescueSiren() {
  try {
    if (sirenInterval) {
      clearInterval(sirenInterval);
      sirenInterval = null;
    }
    if (sirenOscillator) {
      sirenOscillator.stop();
      sirenOscillator.disconnect();
      sirenOscillator = null;
    }
    if (sirenGainNode) {
      sirenGainNode.disconnect();
      sirenGainNode = null;
    }
  } catch (e) {
    // Ignore teardown errors
  }
}

