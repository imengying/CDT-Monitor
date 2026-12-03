declare module '*build/index.js' {
  import { CloudflareWorkersModule } from '@cloudflare/workers-types'
  import type { D1Database } from '@cloudflare/workers-types'

  // The generated Rust entrypoint forwards the environment to Wasm. This test
  // adapter replaces DB and adds a clock binding used only by the fixture.
  export interface TestEnv {
    DB: D1Database
    FIXED_TIME_MS?: number
  }

  export default class Worker extends CloudflareWorkersModule.WorkerEntrypoint<TestEnv> {}
}
