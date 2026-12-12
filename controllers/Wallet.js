// The player's money, in yen. One append-only ledger (wallet/ledger.yaml); the balance is never
// stored: it is wallet/rules.yaml → start_balance plus the ledger's sum, so it cannot drift.
//
//   wallet/rules.yaml   start_balance, bills: [{ id, label, icon, amount, monthly_day | due }]
//   wallet/ledger.yaml  [{ id, at (game ISO), day, amount (+ in, − out), reason, from?, to?, key? }]
//   wallet/flags.yaml   { overdue: { <bill id>|<period>: true } } overdue wakes already sent
//
// Ojisan pay from their own wallet (npcs/<key>/profile.yaml → wallet): money.pay refuses what they don't have.
let RULES = 'wallet/rules.yaml';
let LEDGER = 'wallet/ledger.yaml';
let FLAGS = 'wallet/flags.yaml';

export default class Wallet {
  state = {
    ready: false,
    balance: 0,
    balanceLabel: '¥0',
    weekLabel: '¥0',
    rentLabel: '',
    bills: [], // { id, icon, label, due, amountLabel, paid, overdue }
    ledger: [], // newest first: { when, reason, amount, amountLabel }
    spentBy: {}, // npc key → yen they paid the player
    paidCount: {}, // npc key → how many times they paid
  };

  rules = {};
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

    snapshot: () => ({ balance: this.state.balance, bills: this.state.bills, latest: this.entries.slice(-15), spent_by: this.state.spentBy }),

    history: ({ limit = 30, from } = {}) => this.entries.filter(e => !from || e.from === from || e.to === from).slice(-limit),

    // money.pay {from: <npc key>, amount, reason, key?}: someone gives the player money, out of their own wallet.
    pay: async ({ from, amount, reason, key } = {}) => {
      let { npc } = this.m;
      let p = this.life.resolve(from);
      if (!p) throw new Error('money.pay: unknown NPC ' + from);
      let n = Math.round(Number(amount));
      if (!(n > 0)) throw new Error('money.pay: amount must be a positive number of yen');
      if (!reason) throw new Error('money.pay: reason required');
      let dup = key && this.entries.find(e => e.key === key);
      if (dup) return { ...dup, duplicate: true };
      let have = Number(p.wallet) || 0;
      if (have < n) throw new Error(`money.pay: ${p.key} only has ¥${have} (raise it first with npc.patch {profile: {wallet}} if he went to an ATM)`);
      await npc.patchProfile(p.key, { wallet: have - n });
      let e = await this.add({ amount: n, reason: String(reason), from: p.key, key });
      await this.life.appendMessage('narrator', `from ${this.life.nameOf(p)} · ${reason}`, { kind: 'money', amount: n, location: this.life.state.place });
      await npc.remember(p.key, { day: e.day, when: this.m.clock.label(), kind: 'paid', text: `Gave ${this.life.player.name || 'him'} ¥${n.toLocaleString('en-US')} (${reason}).` });
      post('diary.auto', `+¥${n.toLocaleString('en-US')} from ${this.life.nameOf(p)} (${reason})`).catch(() => {});
      await post('life.refresh');
      return { ...e, balance: this.state.balance };
    },

    // money.spend {amount, reason, to?: <npc key>, key?}: the player pays (a drink, a gift, a cover charge).
    spend: async ({ amount, reason, to, key } = {}) => {
      let n = Math.round(Number(amount));
      if (!(n > 0)) throw new Error('money.spend: amount must be a positive number of yen');
      if (!reason) throw new Error('money.spend: reason required');
      let dup = key && this.entries.find(e => e.key === key);
      if (dup) return { ...dup, duplicate: true };
      if (this.state.balance < n) throw new Error(`money.spend: the player only has ¥${this.state.balance}`);
      let p = to ? this.life.resolve(to) : null;
      if (to && !p) throw new Error('money.spend: unknown NPC ' + to);
      if (p) await this.m.npc.patchProfile(p.key, { wallet: (Number(p.wallet) || 0) + n });
      let e = await this.add({ amount: -n, reason: String(reason), ...(p ? { to: p.key } : {}), key });
      return { ...e, balance: this.state.balance };
    },

    // Bills fall due on their day: paid automatically when the purse allows, else overdue (a wake).
    dueCheck: async () => {
      if (!this.m) return;
      let today = this.m.clock.day();
      for (let b of this.rules.bills || []) {
        let { period, due } = this.period(b);
        if (!due || due > today) continue;
        let key = `bill|${b.id}|${period}`;
        if (this.entries.some(e => e.key === key)) continue;
        if (this.state.balance >= b.amount) {
          await this.add({ amount: -b.amount, reason: b.label, key });
          this.life.notice(`Paid ${b.label}: ¥${b.amount.toLocaleString('en-US')}`);
          continue;
        }
        let flags = (await this.m.yaml.readYaml(FLAGS, {})) || {};
        if (flags.overdue?.[key]) continue;
        await this.m.yaml.writeYaml(FLAGS, { ...flags, overdue: { ...(flags.overdue || {}), [key]: true } });
        this.life.emit('wallet', 'overdue', { token: 'overdue|' + this.life.state.save + '|' + key, bill: { id: b.id, label: b.label, amount: b.amount, due }, balance: this.state.balance, short: b.amount - this.state.balance, context: this.life.context() });
      }
    },
  };

  async add({ amount, reason, from, to, key }) {
    let { clock, yaml } = this.m;
    let e = { id: crypto.randomUUID(), at: clock.iso(), day: clock.day(), amount, reason, ...(from ? { from } : {}), ...(to ? { to } : {}), ...(key ? { key } : {}) };
    await yaml.appendYamlItem(LEDGER, e);
    await this.sync();
    return e;
  }

  /**
   * A bill's current period and due day: monthly bills fall on monthly_day of this month (or next
   * month, when this month's day came before the books opened); one-off bills on `due`.
   */
  period(b) {
    if (b.due) return { period: 'once', due: b.due };
    let d = this.m.clock.now();
    let at = (y, m) => {
      let ym = `${y}-${String(m + 1).padStart(2, '0')}`;
      return { period: ym, due: `${ym}-${String(b.monthly_day || 1).padStart(2, '0')}` };
    };
    let cur = at(d.getFullYear(), d.getMonth());
    if (cur.due >= (this.opened || '')) return cur;
    let next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    return at(next.getFullYear(), next.getMonth());
  }

  async sync() {
    if (!this.m) return;
    let { yaml, clock } = this.m;
    let flags;
    [this.rules, this.entries, flags] = await Promise.all([yaml.readYaml(RULES, {}), yaml.readList(LEDGER), yaml.readYaml(FLAGS, {})]);
    this.rules ||= {};
    // The day the books opened: nothing is owed for bills that fell due before it.
    if (!flags?.opened) await yaml.writeYaml(FLAGS, (flags = { ...(flags || {}), opened: clock.day() }));
    this.opened = flags.opened;
    let s = this.state;
    let yen = n => '¥' + Math.round(Math.abs(n)).toLocaleString('en-US');
    s.balance = (Number(this.rules.start_balance) || 0) + this.entries.reduce((a, e) => a + (Number(e.amount) || 0), 0);
    s.balanceLabel = yen(s.balance);
    let weekAgo = clock.nowMs() - 7 * 86400000;
    s.weekLabel = yen(this.entries.filter(e => e.amount > 0 && Date.parse(e.at) >= weekAgo).reduce((a, e) => a + e.amount, 0));
    s.spentBy = {};
    s.paidCount = {};
    for (let e of this.entries)
      if (e.from && e.amount > 0) {
        s.spentBy[e.from] = (s.spentBy[e.from] || 0) + e.amount;
        s.paidCount[e.from] = (s.paidCount[e.from] || 0) + 1;
      }
    let today = clock.day();
    let fmt = day => new Date(day + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    s.bills = (this.rules.bills || []).map(b => {
      let { period, due } = this.period(b);
      let paid = this.entries.some(e => e.key === `bill|${b.id}|${period}`);
      let overdue = !paid && due <= today;
      return { id: b.id, icon: b.icon || 'nf-fa-file_invoice', label: b.label, due: paid ? 'Paid ♡' : overdue ? 'Overdue!' : fmt(due), amountLabel: yen(b.amount), paid, overdue };
    });
    let rent = s.bills.find(b => b.id === 'rent');
    s.rentLabel = rent ? (rent.paid ? 'Paid ♡' : `${rent.amountLabel} · ${rent.due}`) : '';
    s.ledger = this.entries
      .slice(-30)
      .reverse()
      .map(e => ({ when: new Date(e.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), reason: e.reason, amount: e.amount, amountLabel: (e.amount > 0 ? '+' : '−') + yen(e.amount) }));
    d.update();
  }
}
