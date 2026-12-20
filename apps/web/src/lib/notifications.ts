export interface Notice {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  /** A path inside the app, for example /leads/<id>. */
  link: string | null;
  entity: { type: string; id: string } | null;
  readAt: string | null;
  createdAt: string;
}

/** Fired after notices are marked read, so the bell's count refreshes at once. */
export const NOTIFICATIONS_CHANGED = 'reos:notifications-changed';
export const notificationsChanged = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
