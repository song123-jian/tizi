import { EventEmitter } from 'events'
import { emptyAcceleratedTraffic, type AcceleratedTraffic } from '../../shared/acceleratedTraffic'

const events = new EventEmitter()
let latest = emptyAcceleratedTraffic('disconnected')

export function publishTrafficRate(rate: AcceleratedTraffic): void {
  latest = rate
  events.emit('rate', rate)
}

export function observeTrafficRate(listener: (rate: AcceleratedTraffic) => void): () => void {
  events.on('rate', listener)
  listener(latest)
  return () => {
    events.off('rate', listener)
  }
}
