import type { GrantedPage, PublishingLimit, TokenInfo } from './meta-graph';

/**
 * What scheduled social posts need from Meta (ADR 0035). Two adapters, picked by SOCIAL_PROVIDER:
 * MetaGraph (graph, the real Graph API) and SimulatedSocialGraph (simulator, ADR 0038, nothing leaves
 * the server). `none` uses MetaGraph with socialConfigured false, so every call is refused as not connected.
 * An abstract class so Nest can use it as the injection token.
 */
export abstract class SocialGraph {
  /** Accounts can be connected and posts published. */
  abstract readonly socialConfigured: boolean;
  /** The simulator: accounts it connects are marked simulated and nothing reaches Meta. */
  abstract readonly simulated: boolean;
  abstract readonly version: string;
  abstract readonly loginConfigured: boolean;

  abstract loginDialogUrl(redirectUri: string, state: string): string;
  abstract exchangeLoginCode(code: string, redirectUri: string): Promise<string>;
  abstract me(token: string): Promise<{ id: string; name: string | null }>;
  abstract grantedPages(userToken: string): Promise<GrantedPage[]>;
  abstract pageOfToken(pageToken: string): Promise<Omit<GrantedPage, 'accessToken'>>;
  abstract debugToken(token: string): Promise<TokenInfo>;

  abstract pagePhoto(pageId: string, token: string, imageUrl: string, caption: string): Promise<string>;
  abstract pagePhotoUnpublished(pageId: string, token: string, imageUrl: string): Promise<string>;
  abstract pageMultiPhotoPost(pageId: string, token: string, photoIds: string[], message: string): Promise<string>;
  abstract recentPagePosts(pageId: string, token: string, since: Date): Promise<{ id: string; message: string | null }[]>;

  abstract igImageContainer(
    igId: string,
    token: string,
    imageUrl: string,
    opts: { caption?: string; carouselItem?: boolean },
  ): Promise<string>;
  abstract igCarouselContainer(igId: string, token: string, children: string[], caption: string): Promise<string>;
  abstract igContainerStatus(containerId: string, token: string): Promise<string>;
  abstract igPublish(igId: string, token: string, containerId: string): Promise<string>;
  abstract igPublishingLimit(igId: string, token: string): Promise<PublishingLimit>;
  abstract igRecentMedia(igId: string, token: string): Promise<{ id: string; caption: string | null; timestamp: string | null }[]>;

  abstract permalink(objectId: string, token: string, platform: 'FACEBOOK_PAGE' | 'INSTAGRAM'): Promise<string | null>;
  abstract unsubscribePage(pageId: string, token: string): Promise<void>;
  abstract revoke(userId: string, token: string): Promise<void>;
}
