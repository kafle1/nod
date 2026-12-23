import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "./config.ts";

const ROOM = join(HOME, "voice");
const MODEL = "onnx-community/whisper-small";

/** The words in a voice note, heard on this computer. The first one fetches what it needs, about 400 MB. */
export async function hear(path: string, tell: (words: string) => Promise<unknown>): Promise<string> {
  if (!(await Bun.file(join(ROOM, "ready")).exists())) {
    await tell("This is your first voice note, so I am learning to listen. It takes a minute or two, once.");
    mkdirSync(ROOM, { recursive: true });
    await Bun.write(join(ROOM, "package.json"), "{}");
    await listen([process.execPath, "add", "--silent", "@huggingface/transformers@4", "ogg-opus-decoder@1"]);
  }
  // its own process, so the memory is free again afterwards
  const words = await listen([process.execPath, import.meta.path, path]);
  await Bun.write(join(ROOM, "ready"), "");
  return words;
}

async function listen(command: string[]): Promise<string> {
  const run = Bun.spawn(command, { cwd: ROOM, stdout: "pipe", stderr: "pipe", timeout: 900_000 });
  const [words, complaint] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
  if (await run.exited) throw new Error(`I could not listen to it: ${complaint.trim().split("\n").at(-1)}`);
  return words.trim();
}

if (import.meta.main) {
  const { OggOpusDecoder } = await import(Bun.resolveSync("ogg-opus-decoder", ROOM));
  const { pipeline, env, Tensor } = await import(Bun.resolveSync("@huggingface/transformers", ROOM));
  env.cacheDir = join(ROOM, "models");
  const decoder = new OggOpusDecoder({ sampleRate: 16000 });
  await decoder.ready;
  const { channelData } = await decoder.decodeFile(new Uint8Array(await Bun.file(process.argv[2]!).arrayBuffer()));
  const whisper = await pipeline("automatic-speech-recognition", MODEL, { dtype: "q8" });
  // the library takes everything for English, so ask the model first which language it hears
  const { decoder_start_token_id: start, lang_to_id } = whisper.model.generation_config;
  const { logits } = await whisper.model({
    ...(await whisper.processor(channelData[0].slice(0, 30 * 16000))),
    decoder_input_ids: new Tensor("int64", [BigInt(start)], [1, 1]),
  });
  const [language] = Object.entries<number>(lang_to_id).reduce((a, b) => (logits.data[b[1]] > logits.data[a[1]] ? b : a));
  const { text } = await whisper(channelData[0], { language: language.slice(2, -2), chunk_length_s: 30, stride_length_s: 5 });
  console.log(text.trim());
}
