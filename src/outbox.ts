// Adapted from DeepSeek 8c32a9d src/app/outbox.ts. The local TUI is the
// only reply destination enabled here. Never treat a log as a GitHub send.
import type { OutboundMessage, Outbox as Port, ReplyStatus } from './core/index.ts'
import type { Store } from './store.ts'
type Receipt = OutboundMessage & { status: ReplyStatus }
export class Outbox implements Port {
  constructor(private db: Store) {
    db.effects.handle(
      'reply',
      async (_, id) => {
        db.atomic(() => {
          const receipt = db.get<Receipt>('out', id)
          if (receipt?.status !== 'pending') return
          const local = receipt.channel.source === 'local'
          db.log(
            receipt.ticketId ?? '',
            (local ? '' : '外部回复未启用，仅本地记录 ') + receipt.text,
          )
          db.set('out', id, { ...receipt, status: local ? 'sent' : 'dropped' })
        })
      },
      {
        ordered: true,
        limit: () => (db.get('scheduler', 'paused') ? 0 : 1),
        retry: [5000, 300000],
      },
    )
  }
  send(message: OutboundMessage) {
    this.db.atomic(() => {
      if (this.status(message.id)) return
      this.db.set('out', message.id, { ...message, status: 'pending' })
      this.db.effects.enqueue('reply', message.id, {})
    })
  }
  status(id: string) {
    const r = this.db.get<Receipt>('out', id)
    if (r) return r.status ?? (r.channel.source === 'local' ? 'sent' : 'dropped')
  }
  withdraw(id: string) {
    this.db.atomic(() => {
      if (this.status(id) !== 'pending') return
      this.db.remove('out', id)
      this.db.effects.cancel('reply', id)
    })
  }
}
