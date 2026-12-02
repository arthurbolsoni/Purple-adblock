// F-35 (T-838): a backup type is a playerType, or <playerType>@<platform> for a token asked with another platform.
// `autoplay` alone is asked with platform android (F-09); every other plain type with web.
import { StreamType } from "./interface/stream.enum";

export function tokenParams(type: string): { playerType: string; platform: string } {
  const at = type.indexOf("@");
  if (at > 0) return { playerType: type.slice(0, at), platform: type.slice(at + 1) };
  return { playerType: type, platform: type === StreamType.AUTOPLAY ? "android" : "web" };
}
