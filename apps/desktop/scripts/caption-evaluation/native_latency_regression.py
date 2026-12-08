"""Short native regression for the Intel first-text failures in run 39124619651."""

import argparse
import asyncio
import json
import os
from pathlib import Path
import platform

import numpy as np

from native_replay import montage, replay
from native_latency_policy import latency_policy, release_decision
from process_memory import ProcessMemory
from qualification_corpus import digest
from qualify import offline_control, validate_corpus, validate_native_arch
from prepare import MODELS, STREAMING_COMPONENTS, verify_model

# Include the preceding final, not just isolated utterances: queue contention is
# part of the regression. These offsets are frozen from the failed production run.
WINDOWS = ((0, 60), (140, 180), (350, 420))
SECONDS = sum(end - start + 2 for start, end in WINDOWS)


def regression_audio(corpus, directory):
    samples = np.concatenate(list(montage(corpus, directory, WINDOWS[-1][1])))
    silence = np.zeros(16000, dtype="<f4")
    for start, end in WINDOWS:
        yield silence
        yield samples[start * 16000:end * 16000]
        yield silence


def acceptance(result, candidate=False):
    policy = latency_policy(candidate)
    return {
        "completeRegression": result["audioSeconds"] == SECONDS,
        "textProduced": result["finals"] > 0,
        "firstText": result["firstFromVadStartP95Seconds"] is not None
        and result["firstFromVadStartP95Seconds"] <= policy["firstTextP95Seconds"],
        "finalText": result["finalAfterVadEndP95Seconds"] is not None
        and result["finalAfterVadEndP95Seconds"] <= policy["finalAfterVadEndP95Seconds"],
        "memoryPeak": result["sampledPeakProcessTreeRssBytes"] is not None
        and result["sampledPeakProcessTreeRssBytes"] <= 2 * 1024**3,
    }

def native_command(helper, assets, candidate=None, models=None, threads=None):
    if (candidate is None) != (models is None):
        raise ValueError("Streaming candidate and model directory must be specified together")
    components = STREAMING_COMPONENTS[candidate] if candidate else None
    model_args = ([str((models / filename).resolve()) for filename in (
        *(components[part] for part in ("encoder", "decoder", "joiner")), "tokens.txt")]
        if components else [str((assets / "ggml-base.en-q5_1.bin").resolve())])
    command = [str(helper.resolve()), *model_args,
               str((assets / "ggml-silero-v6.2.0.bin").resolve()), "--diagnostics"]
    if threads is not None:
        command.append(f"--threads={threads}")
    return command


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("corpus", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--assets", type=Path, required=True)
    parser.add_argument("--helper", type=Path, required=True)
    parser.add_argument("--expect-arch", choices=("arm64", "x86_64"), required=True)
    parser.add_argument("--threads", type=int, choices=range(1, 17))
    parser.add_argument("--release-tag", default="",
                        help="Only vMAJOR.MINOR.PATCH-alpha.N allows a measured first-text overrun")
    parser.add_argument("--streaming-models", type=Path,
                        help="Explicit candidate directory; never selected by release builds")
    parser.add_argument("--streaming-candidate", choices=STREAMING_COMPONENTS,
                        default="zipformer-gigaspeech-fp32")
    args = parser.parse_args()
    validate_native_arch(args.expect_arch)
    corpus = validate_corpus(args.corpus)
    manifest = json.loads((args.assets / "manifest.json").read_text())
    for model in manifest["models"]:
        if digest(args.assets / model["file"]) != model["sha256"]:
            raise ValueError("Bundled model checksum mismatch")
    candidate_pins = None
    if args.streaming_models:
        candidate_pins = {filename: verify_model(args.streaming_candidate, args.streaming_models / filename)
                          for filename in MODELS[args.streaming_candidate]["files"]}
    report = {"status": "INCOMPLETE", "profile": "intel-first-text-regression-v2",
              "releaseTag": args.release_tag,
              "latencyPolicy": latency_policy(candidate=bool(args.streaming_models)),
              "windows": WINDOWS, "requiredAudioSeconds": SECONDS,
              "machine": platform.machine(), "platform": platform.platform(),
              "corpusSha256": digest(args.corpus), "helperSha256": digest(args.helper),
              "license": corpus["license"], "attribution": corpus["attribution"],
              "offlineControl": offline_control(), "memoryGrowth": "NOT_MEASURED_SHORT_PROFILE",
              "microphoneToUi": "NOT_RUN", "chineseTranslation": "NOT_RUN", "accuracy": "NOT_SCORED"}
    if candidate_pins:
        report.update({"engine": args.streaming_candidate, "candidatePins": candidate_pins,
                       "replacement": "NOT_AUTHORIZED"})
    args.output.parent.mkdir(parents=True, exist_ok=True)
    try:
        with args.output.with_suffix(".jsonl").open("w") as stream:
            def emit(event):
                stream.write(json.dumps(event) + "\n")
                stream.flush()
            command = native_command(args.helper, args.assets,
                                     args.streaming_candidate if args.streaming_models else None,
                                     args.streaming_models, args.threads)
            memory = ProcessMemory()
            report["replay"] = asyncio.run(replay(command, regression_audio(corpus, args.corpus.parent),
                                                  SECONDS, emit, memory.sample,
                                                  drain_timeout=8 if args.streaming_models else 60))
            report["checks"] = acceptance(report["replay"], candidate=bool(args.streaming_models))
            report["status"] = "PASS" if all(report["checks"].values()) else "FAIL"
            report["releaseDecision"] = release_decision(
                report["checks"], report["replay"]["firstFromVadStartP95Seconds"],
                args.release_tag, candidate=bool(args.streaming_models))
            if not report["releaseDecision"]["allowed"]:
                raise RuntimeError(f"First-text regression failed: {report['checks']}")
            if report["releaseDecision"]["advisoryChecks"]:
                threshold = report["latencyPolicy"]["firstTextP95Seconds"]
                print(f"::warning::Alpha preview only: first-text P95 exceeded {threshold:g} seconds. "
                      "Measurement remains FAIL; packaging is allowed for diagnostic recording. "
                      "This is not a latency or accuracy qualification.", flush=True)
    finally:
        args.output.write_text(json.dumps(report, indent=2) + "\n")
        summary = os.environ.get("GITHUB_STEP_SUMMARY")
        if summary:
            with Path(summary).open("a") as stream:
                stream.write("\n### Native caption latency evidence\n\n```json\n" + json.dumps({
                    "measurementStatus": report["status"],
                    "checks": report.get("checks"),
                    "firstTextP95Seconds": report.get("replay", {}).get("firstFromVadStartP95Seconds"),
                    "releaseDecision": report.get("releaseDecision"),
                }, indent=2) + "\n```\n")


if __name__ == "__main__":
    main()
