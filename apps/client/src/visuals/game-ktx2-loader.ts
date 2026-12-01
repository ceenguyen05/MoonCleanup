import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import wasmUrl from "three/examples/jsm/libs/basis/basis_transcoder.wasm?url";

declare const __MC_BASIS_WORKER_URL__: string;

/** Keep Three's KTX2 parser and format negotiation. Only worker creation differs. */
export class GameKTX2Loader extends KTX2Loader {
  override init(): Promise<void> {
    return (this.transcoderPending ??= fetch(wasmUrl)
      .then(async (response) => {
        if (!response.ok) throw new Error(`Basis decoder: HTTP ${response.status}`);
        const binary = await response.arrayBuffer();
        this.workerPool.setWorkerCreator(() => {
          const worker = new Worker(__MC_BASIS_WORKER_URL__);
          const copy = binary.slice(0);
          worker.postMessage({ type: "init", config: this.workerConfig, transcoderBinary: copy }, [copy]);
          return worker;
        });
      })
      .catch((error: unknown) => {
        this.transcoderPending = null;
        throw error;
      }));
  }

  override dispose(): void {
    this.workerPool.dispose();
    this.transcoderPending = null;
  }
}
