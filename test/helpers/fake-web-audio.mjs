// A fake Web Audio API for content.js. jsdom has none. It records the graph
// that content.js builds so tests can follow a media element to the output:
// source -> voice -> bass -> gain -> destination or limiter.

class FakeAudioParam {
  constructor(value) {
    this.value = value;
  }

  setTargetAtTime(target) {
    // Tests look at where the value ends up, not at the ramp.
    this.value = target;
  }
}

class FakeAudioNode {
  constructor(context, kind, params = {}) {
    this.context = context;
    this.kind = kind;
    this.outputs = new Set();
    for (const [name, value] of Object.entries(params)) this[name] = new FakeAudioParam(value);
  }

  connect(destination) {
    this.outputs.add(destination);
    return destination;
  }

  disconnect() {
    this.outputs.clear();
  }

  // The node this one feeds into. The graph content.js builds is a chain.
  get next() {
    const [first] = this.outputs;
    return first;
  }
}

// Installs window.AudioContext and returns what the page's scripts created.
export function installFakeWebAudio(window, { initialState = 'running', blocked = false } = {}) {
  const contexts = [];
  // A media element can feed only one MediaElementSourceNode, ever.
  const sources = new Map();

  class FakeAudioContext {
    constructor() {
      if (blocked) throw new window.DOMException('AudioContext is not allowed', 'NotAllowedError');
      this.state = initialState;
      this.currentTime = 0;
      this.destination = new FakeAudioNode(this, 'destination');
      this.resumeCalls = 0;
      contexts.push(this);
    }

    createMediaElementSource(media) {
      if (sources.has(media)) {
        throw new window.DOMException('Media element is already associated with an audio source node', 'InvalidStateError');
      }
      const node = new FakeAudioNode(this, 'source');
      node.mediaElement = media;
      sources.set(media, node);
      return node;
    }

    createBiquadFilter() {
      const node = new FakeAudioNode(this, 'biquad', { frequency: 350, Q: 1, gain: 0 });
      node.type = 'lowpass';
      return node;
    }

    createGain() {
      return new FakeAudioNode(this, 'gain', { gain: 1 });
    }

    createDynamicsCompressor() {
      return new FakeAudioNode(this, 'compressor', { threshold: -24, knee: 30, ratio: 12, attack: 0.003, release: 0.25 });
    }

    resume() {
      this.resumeCalls++;
      this.state = 'running';
      return Promise.resolve();
    }
  }

  window.AudioContext = FakeAudioContext;

  return {
    contexts,
    // The nodes between a media element and the output, or null when the
    // element isn't routed through Web Audio.
    graphFor(media) {
      const source = sources.get(media);
      if (!source) return null;
      const voice = source.next;
      const bass = voice?.next;
      const gain = bass?.next;
      const output = gain?.next;
      return { source, voice, bass, gain, output, context: source.context };
    },
    isRouted(media) {
      return sources.has(media);
    }
  };
}
