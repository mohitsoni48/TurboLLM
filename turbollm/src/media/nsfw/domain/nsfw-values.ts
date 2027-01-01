// The Values table of media-generation/nsfw-blur (common.md, MGNB-C-109), read from this one place by the judge
// worker, the frame sampling and the classifier holder. The threshold and the sampled frame count are the starting
// values; the tuning record (tuning/measure-tuning.ts) measures them and the owner signs them off.

export const NSFW_VALUES = {
  /** Score at or above which an image or a sampled frame is flagged (`value:mgnb.threshold`). */
  threshold: 0.5,
  /** Frames sampled per video, evenly spaced, first and last included (`value:mgnb.video.sample_frames`). */
  sampleFrames: 8,
  /** Longest time one item may be judged before it becomes unchecked (`value:mgnb.judge.timeout_s`). */
  judgeTimeoutS: 30,
  /** Idle time after which the loaded classifier is let go (`value:mgnb.classifier.idle_unload_s`). */
  idleUnloadS: 300,
} as const
