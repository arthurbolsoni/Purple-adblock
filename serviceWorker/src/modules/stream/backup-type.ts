// F-35 (T-838): a backup type is a playerType, or <playerType>@<platform> for a token asked with another platform.
// `autoplay` alone is asked with platform android (F-09); every other plain type with web.
// F-41 (T-848): a type ending in ~anon is asked without the viewer's Authorization (`autoplay~anon`).
import { StreamType } from "./interface/stream.enum";

export const ANONYMOUS = "~anon";
// F-43 (T-850): the playerTypes of the channel home page's player and the creator dashboard's (the reference script,
// from TTV-AB), after `site`
export const HOME_BACKUP_TYPES: string[] = ["channel_home_live", "dashboard"];

export function tokenParams(type: string): { playerType: string; platform: string; anonymous: boolean } {
  const anonymous = type.endsWith(ANONYMOUS);
  const name = anonymous ? type.slice(0, -ANONYMOUS.length) : type;
  const at = name.indexOf("@");
  if (at > 0) return { playerType: name.slice(0, at), platform: name.slice(at + 1), anonymous };
  return { playerType: name, platform: name === StreamType.AUTOPLAY ? "android" : "web", anonymous };
}
