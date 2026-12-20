// The rate display has a separate Electron lifecycle and never loads application services.
const boot = (): Promise<unknown> =>
  process.argv.includes('--lucky-rate-bar')
    ? import('./resolve/rateBarWorker')
    : import('./application')

if (__LEGACY_BUILD__) void boot()
else await boot()

export {}
