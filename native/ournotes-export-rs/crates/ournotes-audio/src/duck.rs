//! CRI category gains, `SquareReverse(0.5)` voice ducking, SE ducking,
//! `BgmVolume` tween curves, and loop index wrapping.

use serde::{Deserialize, Serialize};

pub const ACF_GAIN_BGM: f32 = 0.75;
pub const ACF_GAIN_SE: f32 = 0.80;
pub const ACF_GAIN_VOICE: f32 = 0.90;
pub const MONO_PAN_GAIN: f32 = std::f32::consts::FRAC_1_SQRT_2;

pub const VOICE_DUCK_LEVEL: f64 = 0.65;
pub const VOICE_DUCK_RELEASE_SEC: f64 = 0.5;
pub const VOICE_DUCK_CURVE_STRENGTH: f64 = 0.5;

pub const SE_DUCK_LEVEL: f64 = 0.80;
pub const SE_DUCK_RELEASE_SEC: f64 = 0.5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DuckKind {
    Voice,
    Se,
}

#[derive(Debug, Clone, Copy)]
pub struct DuckSpan {
    pub start_sample: usize,
    pub end_sample: Option<usize>,
    pub kind: DuckKind,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BgmVolumeTweenPoint {
    pub time_ms: f64,
    pub volume: f64,
    pub duration_ms: f64,
}

/// CRI `SquareReverse(s)`: `1 - (1 - x)^(1 + s)`.
pub fn evaluate_duck_release_curve(kind: DuckKind, x: f64) -> f64 {
    let clamped = x.clamp(0.0, 1.0);
    match kind {
        DuckKind::Voice => 1.0 - (1.0 - clamped).powf(1.0 + VOICE_DUCK_CURVE_STRENGTH),
        DuckKind::Se => clamped,
    }
}

pub fn compute_bgm_duck_gain_buffer(
    total_samples: usize,
    sample_rate: u32,
    spans: &[DuckSpan],
) -> Vec<f32> {
    let mut gains = vec![1.0_f32; total_samples];
    if total_samples == 0 || spans.is_empty() {
        return gains;
    }

    let sr = f64::from(sample_rate);
    for span in spans {
        let level = match span.kind {
            DuckKind::Voice => VOICE_DUCK_LEVEL,
            DuckKind::Se => SE_DUCK_LEVEL,
        };
        let release_sec = match span.kind {
            DuckKind::Voice => VOICE_DUCK_RELEASE_SEC,
            DuckKind::Se => SE_DUCK_RELEASE_SEC,
        };
        let level_f32 = level as f32;
        let start = span.start_sample.min(total_samples);
        let end = match span.end_sample {
            None => total_samples,
            Some(e) => e.max(start).min(total_samples),
        };

        for g in &mut gains[start..end] {
            if level_f32 < *g {
                *g = level_f32;
            }
        }

        if span.end_sample.is_some() {
            let release_start = end;
            let release_samples = (release_sec * sr).round().max(1.0) as usize;
            let release_end = total_samples.min(release_start.saturating_add(release_samples));
            for (i, g) in gains[release_start..release_end].iter_mut().enumerate() {
                let x = (i as f64) / (release_samples as f64);
                let v = (level + (1.0 - level) * evaluate_duck_release_curve(span.kind, x)) as f32;
                if v < *g {
                    *g = v;
                }
            }
        }
    }
    gains
}

pub fn compute_bgm_volume_tween_buffer(
    total_samples: usize,
    sample_rate: u32,
    tweens: &[BgmVolumeTweenPoint],
    initial_volume: f32,
) -> Vec<f32> {
    let mut gains = vec![initial_volume; total_samples];
    if total_samples == 0 || tweens.is_empty() {
        return gains;
    }

    let mut sorted = tweens.to_vec();
    sorted.sort_by(|a, b| a.time_ms.total_cmp(&b.time_ms));
    let sr = f64::from(sample_rate);
    let mut current_vol = initial_volume;
    let mut cursor: usize = 0;

    for tw in &sorted {
        let start = ((tw.time_ms / 1000.0) * sr)
            .round()
            .max(0.0)
            .min(total_samples as f64) as usize;
        let start = start.max(cursor);
        for g in &mut gains[cursor..start] {
            *g = current_vol;
        }
        let dur_samples = ((tw.duration_ms / 1000.0) * sr).round().max(0.0) as usize;
        let target = tw.volume.max(0.0) as f32;
        let end = total_samples.min(start.saturating_add(dur_samples));
        if end > start && dur_samples > 0 {
            for (offset, g) in gains[start..end].iter_mut().enumerate() {
                let p = (offset as f32) / (dur_samples as f32);
                *g = current_vol + (target - current_vol) * p;
            }
        }
        current_vol = target;
        cursor = end;
    }
    for g in &mut gains[cursor..total_samples] {
        *g = current_vol;
    }
    gains
}

pub fn resolve_loop_sample_index(
    played_samples: usize,
    total_length: usize,
    loop_start: Option<usize>,
    loop_end: Option<usize>,
) -> usize {
    if total_length == 0 {
        return 0;
    }
    if let (Some(ls), Some(le)) = (loop_start, loop_end)
        && le > ls
        && le <= total_length
    {
        if played_samples < le {
            return played_samples;
        }
        return ls + ((played_samples - ls) % (le - ls));
    }
    played_samples % total_length
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ducking_curves_match_acf_reference() {
        assert_eq!(evaluate_duck_release_curve(DuckKind::Voice, 0.0), 0.0);
        assert!(
            (evaluate_duck_release_curve(DuckKind::Voice, 0.5) - (1.0 - 0.5_f64.powf(1.5))).abs()
                < 1e-6
        );
        assert_eq!(evaluate_duck_release_curve(DuckKind::Voice, 1.0), 1.0);
        assert_eq!(evaluate_duck_release_curve(DuckKind::Se, 0.5), 0.5);

        let duck = compute_bgm_duck_gain_buffer(
            6000,
            1000,
            &[
                DuckSpan {
                    start_sample: 1000,
                    end_sample: Some(2000),
                    kind: DuckKind::Voice,
                },
                DuckSpan {
                    start_sample: 1500,
                    end_sample: Some(2100),
                    kind: DuckKind::Se,
                },
                DuckSpan {
                    start_sample: 4000,
                    end_sample: Some(4500),
                    kind: DuckKind::Se,
                },
            ],
        );
        assert_eq!(duck[500], 1.0);
        assert!((duck[1200] - 0.65).abs() < 1e-6);
        assert!((duck[1700] - 0.65).abs() < 1e-6);
        assert!(duck[2250] > 0.65 && duck[2250] < 1.0);
        assert_eq!(duck[3000], 1.0);
        assert!((duck[4200] - 0.80).abs() < 1e-6);
        assert!((duck[4750] - 0.90).abs() < 1e-6);
        assert_eq!(duck[5500], 1.0);
    }

    #[test]
    fn release_end_sample_beyond_total_is_clamped() {
        let tail_past_end = compute_bgm_duck_gain_buffer(
            100,
            48_000,
            &[DuckSpan {
                start_sample: 0,
                end_sample: Some(999_999),
                kind: DuckKind::Voice,
            }],
        );
        assert_eq!(tail_past_end.len(), 100);
        assert!(tail_past_end.iter().all(|g| (*g - 0.65).abs() < 1e-6));

        let both_past_end = compute_bgm_duck_gain_buffer(
            100,
            48_000,
            &[DuckSpan {
                start_sample: 500,
                end_sample: Some(600),
                kind: DuckKind::Voice,
            }],
        );
        assert!(both_past_end.iter().all(|g| (*g - 1.0).abs() < 1e-6));

        let partial_tail = compute_bgm_duck_gain_buffer(
            100,
            48_000,
            &[DuckSpan {
                start_sample: 80,
                end_sample: Some(999_999),
                kind: DuckKind::Voice,
            }],
        );
        assert!(partial_tail[..80].iter().all(|g| (*g - 1.0).abs() < 1e-6));
        assert!(partial_tail[80..].iter().all(|g| (*g - 0.65).abs() < 1e-6));
    }

    #[test]
    fn golden_vectors_duck_envelope_match_spec() {
        let raw = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../../test-vectors/duck-envelope.json"
        ));
        let v: serde_json::Value = serde_json::from_str(raw).unwrap();
        let sample_rate = u32::try_from(v["sampleRate"].as_u64().unwrap()).unwrap();
        let total_samples = usize::try_from(v["totalSamples"].as_u64().unwrap()).unwrap();
        let tol = v["tolerance"].as_f64().unwrap();
        assert_eq!(sample_rate, 48_000);
        assert_eq!(total_samples, 48_000);
        assert!(tol > 0.0 && tol < 0.01);

        // Independent reference curve from the spec formula (voice: 0.65 + SquareReverse 1-(1-x)^1.5 over 0.5s
        // release; se: 0.80 + linear over 0.5s release; min-combined across spans, open-ended when endSample null).
        let ref_gain_at = |spans_json: &serde_json::Value, i: usize| -> f64 {
            let mut out = 1.0_f64;
            for s in spans_json.as_array().unwrap() {
                let level = match s["kind"].as_str().unwrap() {
                    "voice" => 0.65_f64,
                    "se" => 0.80_f64,
                    other => panic!("unknown duck kind {other}"),
                };
                let release_samples = 24_000_usize; // round(0.5 * 48000)
                let start = (usize::try_from(s["startSample"].as_u64().unwrap()).unwrap()).min(total_samples);
                let end = match s["endSample"].as_u64() {
                    None => total_samples,
                    Some(e) => (usize::try_from(e).unwrap()).max(start).min(total_samples),
                };
                let has_release = !s["endSample"].is_null();
                let v = if i >= start && i < end {
                    level
                } else if has_release && i >= end && i < end.saturating_add(release_samples) {
                    let x = ((i - end) as f64) / (release_samples as f64);
                    let curve = match s["kind"].as_str().unwrap() {
                        "voice" => 1.0 - (1.0 - x).powf(1.5),
                        "se" => x,
                        _ => unreachable!(),
                    };
                    level + (1.0 - level) * curve
                } else {
                    1.0
                };
                if v < out {
                    out = v;
                }
            }
            out
        };

        let mut contradictory_ranges = 0usize;
        for case in v["cases"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let spans: Vec<DuckSpan> = case["spans"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| DuckSpan {
                    start_sample: usize::try_from(s["startSample"].as_u64().unwrap()).unwrap(),
                    end_sample: if s["endSample"].is_null() {
                        None
                    } else {
                        Some(usize::try_from(s["endSample"].as_u64().unwrap()).unwrap())
                    },
                    kind: match s["kind"].as_str().unwrap() {
                        "voice" => DuckKind::Voice,
                        "se" => DuckKind::Se,
                        other => panic!("case {name}: unknown duck kind {other}"),
                    },
                })
                .collect();
            let g = compute_bgm_duck_gain_buffer(total_samples, sample_rate, &spans);
            assert_eq!(g.len(), total_samples, "case {name}: gain buffer length");

            let mut case_max_err = 0.0_f64;
            for p in case["samplePoints"].as_array().unwrap() {
                let idx = usize::try_from(p["index"].as_u64().unwrap()).unwrap();
                let expected = p["expected"].as_f64().unwrap();
                assert!(idx < g.len(), "case {name}: sample index {idx} out of range");
                let err = (f64::from(g[idx]) - expected).abs();
                assert!(
                    err <= tol,
                    "case {name} point {idx}: actual {} expected {expected} (err {err} > tol {tol})",
                    g[idx]
                );
                case_max_err = case_max_err.max(err);
            }

            let min_g = g.iter().fold(f32::INFINITY, |a, &b| a.min(b));
            let max_g = g.iter().fold(f32::NEG_INFINITY, |a, &b| a.max(b));
            let min_expected = case["minExpected"].as_f64().unwrap();
            let max_expected = case["maxExpected"].as_f64().unwrap();
            assert!(
                (f64::from(min_g) - min_expected).abs() <= tol,
                "case {name}: min gain {min_g} vs expected {min_expected}"
            );
            assert!(
                (f64::from(max_g) - max_expected).abs() <= tol,
                "case {name}: max gain {max_g} vs expected {max_expected}"
            );

            for r in case["rangeAssertions"].as_array().unwrap() {
                let from = usize::try_from(r["from"].as_u64().unwrap()).unwrap();
                let to = usize::try_from(r["to"].as_u64().unwrap()).unwrap();
                let rmin = r["min"].as_f64().unwrap();
                let rmax = r["max"].as_f64().unwrap();
                assert!(from < to && to <= total_samples, "case {name}: bad range [{from}, {to})");

                // A range bound that contradicts a samplePoint inside the very same JSON is unsatisfiable as
                // stated. Known upstream generator defect in v1 duck-envelope.json: normal-voice
                // rangeAssertions[2] {from:30000, to:48000, min:1, max:1} uses 0.25s release length while its own
                // samplePoints place release end at end(18000)+24000 = 42000. For such a contradicted entry only,
                // assert the stricter per-sample independent spec formula over [from, to) instead of skipping it.
                let self_contradictory = case["samplePoints"].as_array().unwrap().iter().any(|p| {
                    let idx = usize::try_from(p["index"].as_u64().unwrap()).unwrap();
                    let expected = p["expected"].as_f64().unwrap();
                    idx >= from && idx < to && (expected < rmin - tol || expected > rmax + tol)
                });
                if self_contradictory {
                    contradictory_ranges += 1;
                    eprintln!(
                        "golden duck NOTE: self-contradictory rangeAssertion in case {name} [{from}, {to}) \
                         [{rmin}, {rmax}] contradicted by samplePoints; verifying exact spec curve per sample"
                    );
                    for (offset, gain) in g[from..to].iter().enumerate() {
                        let idx = from + offset;
                        let expected = ref_gain_at(&case["spans"], idx);
                        let err = (f64::from(*gain) - expected).abs();
                        assert!(
                            err <= tol,
                            "case {name} contradicted-range sample {idx}: actual {} vs spec {expected} (err {err} > tol {tol})",
                            gain
                        );
                    }
                    continue;
                }

                for (offset, gain) in g[from..to].iter().enumerate() {
                    let val = f64::from(*gain);
                    assert!(
                        val >= rmin - tol && val <= rmax + tol,
                        "case {name} range [{from}, {to}) idx {}: gain {val} outside [{rmin}, {rmax}] (tol {tol})",
                        from + offset
                    );
                }
            }
            // Also cross-check independent spec formula across the full buffer so reference curve is proven too.
            for (idx, &g) in g.iter().enumerate() {
                let expected = ref_gain_at(&case["spans"], idx);
                assert!(
                    (f64::from(g) - expected).abs() <= tol,
                    "case {name} full-buffer spec check idx {idx}: actual {g} vs spec {expected}"
                );
            }
            eprintln!("golden duck case {name}: max_sample_err={case_max_err:.6e}");
        }
        assert!(
            contradictory_ranges <= 1,
            "unexpected new self-contradictory rangeAssertions in duck-envelope.json: {contradictory_ranges}"
        );
    }

    #[test]
    fn bgm_volume_tween_and_loop_wrapping_match_reference() {
        let tween = compute_bgm_volume_tween_buffer(
            3000,
            1000,
            &[BgmVolumeTweenPoint {
                time_ms: 1000.0,
                volume: 0.4,
                duration_ms: 1000.0,
            }],
            1.0,
        );
        assert_eq!(tween[500], 1.0);
        assert!((tween[1500] - 0.7).abs() < 1e-6);
        assert!((tween[2500] - 0.4).abs() < 1e-6);

        assert_eq!(resolve_loop_sample_index(15, 200, Some(50), Some(150)), 15);
        assert_eq!(resolve_loop_sample_index(150, 200, Some(50), Some(150)), 50);
        assert_eq!(resolve_loop_sample_index(265, 200, Some(50), Some(150)), 65);
    }
}
