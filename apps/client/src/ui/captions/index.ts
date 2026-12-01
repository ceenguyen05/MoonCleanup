export { CaptionLayer } from "./Captions";
export {
  CAPTION_DEDUPE_MS,
  CAPTION_LIFETIME_MS,
  CAPTION_MAX_VISIBLE,
  captionTextFor,
  pruneCaptions,
  raiseCaption,
  type CaptionLine,
} from "./caption-model";
export {
  CAPTIONS_STORAGE_KEY,
  CaptionContext,
  captionStore,
  createCaptionStore,
  pushCaption,
  useCaptionStore,
  useCaptions,
  type CaptionState,
  type CaptionStore,
  type CaptionStoreOptions,
} from "./caption-store";
