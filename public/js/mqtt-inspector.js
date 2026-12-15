const { markRaw } = Vue;

const WINDOW_MS = 60000;
let pendingTopics = Object.create(null);

export const methods = {
  showMqttInspector() {
    this.closeMobileNav();
    this.closeSystemOverviewValues();
    this.closeStatusOverview();
    this.closeWarningLog();
    this.closeWatch();
    this.currentView = 'mqtt-inspector';
    this.currentTable = null;
    this.startMqttInspector();
  },

  startMqttInspector() {
    this.closeMqttInspector();
    pendingTopics = Object.create(null);
    this.mqttInspector = {
      topics: {},
      connection: 'connecting',
      connectionText: 'Connecting',
      error: null,
      now: Date.now(),
    };

    this.mqttInspectorTimer = setInterval(() => {
      const now = Date.now();
      const cutoff = now - WINDOW_MS;
      const activeTopics = {};
      const topics = new Set([
        ...Object.keys(this.mqttInspector.topics),
        ...Object.keys(pendingTopics),
      ]);
      for (const topic of topics) {
        const buckets = (this.mqttInspector.topics[topic] || [])
          .filter((bucket) => bucket.timestamp >= cutoff);
        const pendingCount = pendingTopics[topic] || 0;
        if (pendingCount) buckets.push({ timestamp: now, count: pendingCount });
        if (buckets.length) activeTopics[topic] = buckets;
      }
      pendingTopics = Object.create(null);
      this.mqttInspector.topics = activeTopics;
      this.mqttInspector.now = now;
    }, 1000);

    const source = markRaw(new EventSource('/api/mqtt-inspector/events'));
    this.mqttInspectorSource = source;
    source.addEventListener('status', (event) => {
      const status = JSON.parse(event.data);
      this.mqttInspector.connection = status.state === 'connected' ? 'connected' : 'connecting';
      this.mqttInspector.connectionText = status.state === 'connected'
        ? 'MQTT connected'
        : 'Connecting to MQTT';
    });
    source.addEventListener('topic', (event) => {
      try {
        const { topic } = JSON.parse(event.data);
        if (typeof topic !== 'string' || (topic !== 'osh' && !topic.startsWith('osh/'))) {
          throw new Error('Received an invalid topic from the MQTT stream.');
        }
        pendingTopics[topic] = (pendingTopics[topic] || 0) + 1;
      } catch (err) {
        this.mqttInspector.error = `Invalid MQTT inspector event: ${err.message}`;
      }
    });
    source.addEventListener('error', (event) => {
      if (event.data) {
        const error = JSON.parse(event.data);
        this.mqttInspector.connection = 'error';
        this.mqttInspector.connectionText = 'MQTT disconnected';
        this.mqttInspector.error = error.message;
        this.closeMqttInspector();
      } else if (this.mqttInspector.connection !== 'error') {
        this.mqttInspector.connection = 'connecting';
        this.mqttInspector.connectionText = 'Reconnecting to MQTT';
      }
    });
  },

  closeMqttInspector() {
    if (this.mqttInspectorSource) this.mqttInspectorSource.close();
    this.mqttInspectorSource = null;
    if (this.mqttInspectorTimer) clearInterval(this.mqttInspectorTimer);
    this.mqttInspectorTimer = null;
    pendingTopics = Object.create(null);
  },
};
