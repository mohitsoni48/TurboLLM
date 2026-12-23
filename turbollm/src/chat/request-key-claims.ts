// The forced sends under way, by request key, for one daemon (CHEF-C-053, CHEF-C-105). A claim either registers the
// caller as the one send of its key or answers the send already under way, in one synchronous step, so no await can
// split the check from the registration. A waiter claims again once the earlier send ends; a key is dropped when its
// send ends. Knows nothing about media: the caller decides what running a key means.

/** A claim's answer: run now (and call `runs` once the send has ended), or wait for the send under way. */
export type RequestKeyClaim = { runs: () => void } | { waits: Promise<void> }

export class RequestKeyClaims {
  private readonly underWay = new Map<string, Promise<void>>()

  claim(key: string): RequestKeyClaim {
    const earlier = this.underWay.get(key)
    if (earlier !== undefined) return { waits: earlier }
    let ended = () => {}
    const sendEnded = new Promise<void>((resolve) => {
      ended = resolve
    })
    this.underWay.set(key, sendEnded)
    return {
      runs: () => {
        if (this.underWay.get(key) === sendEnded) this.underWay.delete(key)
        ended()
      },
    }
  }
}
