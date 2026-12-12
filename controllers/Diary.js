// The player's diary: the meta-NPC writes it in his voice (diary.write), and the engine notes the
// facts (who he met, what he earned, the nights that faded to black). Plus his little goals.
//
//   diary/entries.yaml  append-only [{ day, time, text, kind: diary|auto }]
//   diary/goals.yaml    [{ id, text, done }]
let ENTRIES = 'diary/entries.yaml';
let GOALS = 'diary/goals.yaml';

export default class Diary {
  state = {
    ready: false,
    goals: [],
    days: [], // newest first: { id, label, earned }
    current: '',
    day: null, // { label, entries: [{ time, text, auto }] }
  };

  entries = [];

  get life() {
    return globalThis.rawctrls?.life || null;
  }

  get m() {
    return this.life?.m;
  }

  actions = {
    init: async () => {
      await this.sync();
      this.state.ready = true;
    },

    sync: () => this.sync(),

    open: id => {
      this.state.current = id;
      this.build();
    },

    // An engine fact, in passing.
    auto: async text => this.append({ text: String(text), kind: 'auto' }),

    // diary.write {text}: a diary entry in the player's own voice.
    write: async ({ text } = {}) => {
      if (!String(text || '').trim()) throw new Error('diary.write: text required');
      return this.append({ text: String(text), kind: 'diary' });
    },

    // diary.goal {id?, text?, done?}: add a goal, or tick one off.
    goal: async ({ id, text, done } = {}) => {
      let out;
      await this.m.yaml.updateYaml(GOALS, list => {
        list = list || [];
        let g = id && list.find(x => x.id === id);
        if (g) {
          if (text != null) g.text = String(text);
          if (done != null) g.done = !!done;
          out = g;
        } else {
          if (!text) throw new Error('diary.goal: text required for a new goal (or an existing id)');
          out = { id: id || 'goal-' + Math.random().toString(36).slice(2, 7), text: String(text), done: !!done };
          list.push(out);
        }
        return list;
      });
      await this.sync();
      if (out.done) this.life.notice(`Goal done: ${out.text} ♡`);
      return out;
    },
  };

  async append(e) {
    let { clock, yaml } = this.m;
    let entry = { day: clock.day(), time: clock.hm(), ...e };
    await yaml.appendYamlItem(ENTRIES, entry);
    if (this.state.current === '' || this.state.current === entry.day) this.state.current = entry.day;
    await this.sync();
    return entry;
  }

  async sync() {
    if (!this.m) return;
    let goals;
    [this.entries, goals] = await Promise.all([this.m.yaml.readList(ENTRIES), this.m.yaml.readList(GOALS)]);
    this.state.goals = goals;
    this.build();
  }

  build() {
    let s = this.state;
    let label = day => new Date(day + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    let ledger = globalThis.rawctrls?.wallet?.entries || [];
    let days = [...new Set(this.entries.map(e => e.day))].sort().reverse();
    s.days = days.map(id => {
      let earned = ledger.filter(e => e.day === id && e.amount > 0).reduce((a, e) => a + e.amount, 0);
      return { id, label: label(id), earned: earned ? '¥' + earned.toLocaleString('en-US') : '' };
    });
    if (!days.includes(s.current)) s.current = days[0] || '';
    s.day = s.current ? { label: label(s.current), entries: this.entries.filter(e => e.day === s.current).map(e => ({ time: e.time, text: e.text, auto: e.kind === 'auto' })) } : null;
    d.update();
  }
}
