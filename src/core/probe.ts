import { runProcess } from "./process";
import { VideoMetadata } from "../shared/types";
import { statSync } from "node:fs";

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
  channels?: number;
  sample_rate?: string;
}

interface ProbeResult {
  format?: { duration?: string };
  streams?: ProbeStream[];
}

/** Parse an FFprobe rate such as "30000/1001"; returns 0 for missing or invalid values like "0/0". */
export function parseFrameRate(value: string | undefined): number {
  if (!value) return 0;
  const [numerator, denominator] = value.split("/").map(Number);
  const rate = denominator === undefined ? numerator : denominator ? numerator / denominator : NaN;
  return Number.isFinite(rate) && rate > 0 ? rate : 0;
}

/** Prefer the average rate; r_frame_rate can report field rates (e.g. 50 for 25i) or odd TS timebases. */
export function pickFrameRate(stream: Pick<ProbeStream, "r_frame_rate" | "avg_frame_rate">): number {
  const average = parseFrameRate(stream.avg_frame_rate);
  if (average > 0 && average <= 240) return average;
  const real = parseFrameRate(stream.r_frame_rate);
  return real > 0 && real <= 240 ? real : 0;
}

export async function probeFile(ffprobePath: string, inputPath: string): Promise<VideoMetadata> {
  const output = await runProcess(ffprobePath, [
    "-v", "error", "-print_format", "json", "-show_format", "-show_streams", inputPath
  ]);
  const data = JSON.parse(output) as ProbeResult;
  const streams = data.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  if (!video?.width || !video.height) throw new Error("Geen bruikbare videostream gevonden.");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  const formatDuration = Number(data.format?.duration);
  const duration = Number.isFinite(formatDuration) && formatDuration > 0 ? formatDuration : Number(video.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("De videoduur kon niet worden bepaald.");
  return {
    size: statSync(inputPath).size,
    duration,
    width: video.width,
    height: video.height,
    frameRate: pickFrameRate(video),
    videoCodec: video.codec_name ?? "onbekend",
    audioCodec: audio?.codec_name ?? null,
    audioChannels: audio?.channels ?? null,
    audioSampleRate: audio?.sample_rate ? Number(audio.sample_rate) : null
  };
}
