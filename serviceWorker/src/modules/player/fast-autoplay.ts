// F-53 (T-854): after a break that only the autoplay backups (360p) could serve, the next break tries them first.
//
// The behavior of the reference script (FastAutoplayFirstTry, on by default), reimplemented, no code copied
// (docs/research.md). When every source-quality type had ads at a break, the next break of the same channel usually has
// them too: reading them first costs time before the player gets live segments. A break ends:
// - served by a type that is not autoplay: the next one uses the normal order;
// - served only by autoplay after ESCAPE_TYPES or more other types had ads: the next one tries autoplay first;
// - served only by autoplay tried first: one more such break. Every REPROBE_BREAKS of them in a row, the next break
//   uses the normal order once, so a channel whose source types are clean again gets them back.
import { tokenParams } from "../stream/backup-type";
import { StreamType } from "../stream/interface/stream.enum";

export const ESCAPE_TYPES = 4;
export const REPROBE_BREAKS = 5;

// autoplay with any platform, with or without Authorization (F-35, F-41)
export const isAutoplayType = (type: string) => tokenParams(type).playerType === StreamType.AUTOPLAY;

export class FastAutoplay {
  private escape = false;
  private consecutive = 0;
  private inBreak = false;
  private firstThisBreak = false;
  private served = new Set<string>();
  private withAds = new Set<string>();

  // the order of `types` for a poll of a break; the first poll of a break decides it for the whole break
  order(types: string[], enabled: boolean): string[] {
    if (!this.inBreak) {
      this.inBreak = true;
      this.served.clear();
      this.withAds.clear();
      this.firstThisBreak = false;
      if (enabled && this.escape) {
        if (this.consecutive >= REPROBE_BREAKS) this.consecutive = 0;
        else this.firstThisBreak = true;
      }
    }
    if (!enabled || !this.firstThisBreak) return types;
    const autoplay = types.filter(isAutoplayType);
    if (!autoplay.length) return types;
    return [...autoplay, ...types.filter((type) => !isAutoplayType(type))];
  }

  // a type given to the player in this break
  servedType(type: string) {
    if (this.inBreak) this.served.add(type);
  }

  // a type whose backup had ad segments in this break
  hadAds(type: string) {
    if (this.inBreak) this.withAds.add(type);
  }

  breakOver() {
    if (!this.inBreak) return;
    this.inBreak = false;
    const served = [...this.served];
    if (!served.length) return;
    if (served.some((type) => !isAutoplayType(type))) {
      this.escape = false;
      this.consecutive = 0;
      return;
    }
    if (this.firstThisBreak) {
      this.consecutive++;
      return;
    }
    if ([...this.withAds].filter((type) => !isAutoplayType(type)).length >= ESCAPE_TYPES) {
      this.escape = true;
      this.consecutive = 0;
    }
  }

  // for the tests and the diagnostic log: whether the next break starts with autoplay
  get armed(): boolean {
    return this.escape && this.consecutive < REPROBE_BREAKS;
  }
}
