import { createInterface } from 'node:readline'

// True after Enter; false when input ends or Ctrl-C closes it.
export function waitForEnter({ input = process.stdin, output = process.stdout } = {}) {
  return new Promise((done) => {
    const lines = createInterface({ input, output })
    // Settle before closing: close() emits 'close' at once, and the first answer wins.
    lines.question('Press Enter to continue, Ctrl-C to stop. ', () => {
      done(true)
      lines.close()
    })
    lines.on('close', () => done(false))
  })
}
