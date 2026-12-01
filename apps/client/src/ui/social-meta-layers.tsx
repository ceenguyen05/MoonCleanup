// One mount point for the W10 social UI and the W11 meta UI: provides their stores and intent ports and draws both layers.
// UiRoot renders this in place of wiring each context by hand.

import type { ReactElement } from "react";
import { MetaLayer } from "./meta/Meta";
import { NO_META_INTENTS, UiMetaIntentsContext, type MetaIntentPort } from "./meta/meta-intents";
import { MetaContext, type MetaStore } from "./meta/meta-store";
import { SocialLayer } from "./social/Social";
import { NO_SOCIAL_INTENTS, UiSocialIntentsContext, type SocialIntentPort } from "./social/social-intents";
import { SocialContext, type SocialStore } from "./social/social-store";

export interface SocialMetaLayersProps {
  readonly socialStore: SocialStore;
  readonly metaStore: MetaStore;
  readonly socialIntents?: SocialIntentPort;
  readonly metaIntents?: MetaIntentPort;
}

export function SocialMetaLayers({
  socialStore,
  metaStore,
  socialIntents = NO_SOCIAL_INTENTS,
  metaIntents = NO_META_INTENTS,
}: SocialMetaLayersProps): ReactElement {
  return (
    <SocialContext.Provider value={socialStore}>
      <UiSocialIntentsContext.Provider value={socialIntents}>
        <MetaContext.Provider value={metaStore}>
          <UiMetaIntentsContext.Provider value={metaIntents}>
            <SocialLayer />
            <MetaLayer />
          </UiMetaIntentsContext.Provider>
        </MetaContext.Provider>
      </UiSocialIntentsContext.Provider>
    </SocialContext.Provider>
  );
}
