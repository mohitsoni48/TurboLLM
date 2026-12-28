//! The adapter against a stand-in for TurboLLM that behaves as its engines
//! do, with their different small print.

use dive_runtime::{
    ChoiceOption, ChoiceRequest, GatewayRuntime, ImageData, LocateRequest, ModelRuntime,
    TextRequest, TurboLlm,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

type Answer = (u16, String);

struct Service {
    base_url: String,
    /// The model it says is loaded.
    model: Arc<Mutex<Value>>,
    /// Every chat: its path, its mark and its body.
    asked: Arc<Mutex<Vec<(String, String, Value)>>>,
}

impl Service {
    async fn start(answer: impl Fn(&Value) -> Answer + Send + Sync + 'static) -> Service {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let model = Arc::new(Mutex::new(
            json!({"id": "big-one", "name": "Big One", "sees": true, "family": "gemma4", "size_bytes": 9_000_000_000_u64}),
        ));
        let loaded = model.clone();
        let asked: Arc<Mutex<Vec<(String, String, Value)>>> = Arc::default();
        let (log, answer) = (asked.clone(), Arc::new(answer));
        tokio::spawn(async move {
            while let Ok((mut to, _)) = listener.accept().await {
                let (log, answer, loaded) = (log.clone(), answer.clone(), loaded.clone());
                tokio::spawn(async move {
                    let mut got = Vec::new();
                    let (head, from) = loop {
                        let mut part = [0u8; 4096];
                        let n = to.read(&mut part).await.unwrap_or(0);
                        got.extend_from_slice(&part[..n]);
                        if let Some(at) = got.windows(4).position(|w| w == b"\r\n\r\n") {
                            break (String::from_utf8_lossy(&got[..at]).to_string(), at + 4);
                        }
                        if n == 0 {
                            return;
                        }
                    };
                    let field = |name: &str| {
                        head.lines()
                            .find_map(|l| {
                                l.split_once(": ")
                                    .filter(|(n, _)| n.eq_ignore_ascii_case(name))
                                    .map(|(_, v)| v.to_string())
                            })
                            .unwrap_or_default()
                    };
                    let length: usize = field("content-length").parse().unwrap_or(0);
                    while got.len() < from + length {
                        let mut part = [0u8; 65536];
                        let n = to.read(&mut part).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        got.extend_from_slice(&part[..n]);
                    }
                    let body: Value = serde_json::from_slice(&got[from..])
                        .unwrap_or_else(|_| json!(String::from_utf8_lossy(&got[from..])));
                    let path = head.lines().next().unwrap_or_default().to_string();
                    let (status, text) = if path.starts_with("GET /api/v1/dive/model ") {
                        (200, json!({"model": *loaded.lock().unwrap()}).to_string())
                    } else {
                        log.lock()
                            .unwrap()
                            .push((path, field("x-turbo-dive"), body.clone()));
                        answer(&body)
                    };
                    let _ = to.write_all(format!("HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len()).as_bytes()).await;
                });
            }
        });
        Service {
            base_url,
            model,
            asked,
        }
    }

    async fn runtime(&self) -> Arc<GatewayRuntime> {
        TurboLlm::new(&self.base_url)
            .unwrap()
            .model()
            .await
            .unwrap()
    }

    /// The loaded model is another one from now on.
    fn loads(&self, model: Value) {
        *self.model.lock().unwrap() = model;
    }

    fn bodies(&self) -> Vec<Value> {
        self.asked
            .lock()
            .unwrap()
            .iter()
            .map(|a| a.2.clone())
            .collect()
    }
}

fn picture(width: u32, height: u32) -> ImageData {
    ImageData::png(
        dive_runtime::image::encode_rgb(&vec![200; (width * height * 3) as usize], width, height)
            .unwrap(),
        width,
        height,
    )
}

fn says(text: &str) -> Answer {
    (200, json!({"choices": [{"message": {"role": "assistant", "content": text}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 9, "completion_tokens": 1}}).to_string())
}

fn refuses(status: u16, why: &str) -> Answer {
    (status, json!({"error": {"message": why}}).to_string())
}

fn choice() -> ChoiceRequest {
    let option = |i: u32, l: &str| ChoiceOption {
        id: i,
        label: l.into(),
    };
    ChoiceRequest {
        context: "A. button \"Save\"\nB. button \"Print\"".into(),
        question: "Which?".into(),
        options: vec![option(70, "A"), option(80, "B")],
    }
}

/// What the user said, whichever way the message is written.
fn question(body: &Value) -> String {
    let content = &body["messages"].as_array().unwrap().last().unwrap()["content"];
    content
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| content[1]["text"].as_str().unwrap().into())
}

fn scored(words: &[(&str, f64)]) -> Answer {
    let top: Vec<Value> = words
        .iter()
        .map(|(t, p)| json!({"token": t, "logprob": p.ln()}))
        .collect();
    (200, json!({"choices": [{"message": {"content": words[0].0}, "finish_reason": "length", "logprobs": {"content": [{"token": words[0].0, "top_logprobs": top}]}}]}).to_string())
}

fn wants_scores(body: &Value) -> bool {
    body.get("logprobs").is_some()
}

#[tokio::test]
async fn an_engine_with_scores_says_how_sure_it_is_in_one_question() {
    let s = Service::start(|_| scored(&[("B", 0.7), (" A", 0.2), ("Well", 0.1)])).await;
    let r = s.runtime().await.choose(choice()).await.unwrap();
    assert!(
        r.chosen == 80 && (r.margin - 0.5 / 0.9).abs() < 1e-3 && (r.option_mass - 0.9).abs() < 1e-3,
        "{r:?}"
    );
    let (path, mark, body) = s.asked.lock().unwrap()[0].clone();
    // The mark keeps what is on the screen out of TurboLLM's request log.
    assert_eq!(
        (path.as_str(), mark.as_str()),
        ("POST /v1/chat/completions HTTP/1.1", "1")
    );
    assert_eq!(
        (
            &body["model"],
            &body["max_tokens"],
            &body["chat_template_kwargs"]["enable_thinking"]
        ),
        (&json!("big-one"), &json!(1), &json!(false))
    );
    assert_eq!(s.bodies().len(), 1);
}

#[tokio::test]
async fn an_engine_without_scores_is_asked_in_words() {
    // It pays no heed to the wish for scores.
    let s = Service::start(|_| says("B")).await;
    let rt = s.runtime().await;
    let r = rt.choose(choice()).await.unwrap();
    assert_eq!((r.chosen, r.margin), (80, 1.0));
    rt.choose(choice()).await.unwrap();
    assert_eq!(
        s.bodies().iter().filter(|b| wants_scores(b)).count(),
        1,
        "the second time it knows"
    );
    // It refuses it.
    let s = Service::start(|b| {
        if wants_scores(b) {
            refuses(400, "logprobs is not supported")
        } else {
            says("A")
        }
    })
    .await;
    assert_eq!(s.runtime().await.choose(choice()).await.unwrap().chosen, 70);
    // It has scores, but opens with something else than a letter.
    let s = Service::start(|b| {
        if wants_scores(b) {
            scored(&[("<think>", 0.99)])
        } else {
            says("<think>hm</think>A")
        }
    })
    .await;
    assert_eq!(s.runtime().await.choose(choice()).await.unwrap().chosen, 70);
    // In doubt it names both, and then the user is asked.
    let s = Service::start(|_| says("B A")).await;
    let r = s.runtime().await.choose(choice()).await.unwrap();
    assert!(r.chosen == 80 && r.margin < 0.3, "{r:?}");
    let s = Service::start(|_| says("NONE")).await;
    assert!(matches!(
        s.runtime().await.choose(choice()).await,
        Err(dive_core::DiveError::BadReply(_))
    ));
}

#[tokio::test]
async fn a_field_that_is_refused_is_left_out_from_then_on() {
    let s = Service::start(|b| match () {
        () if b.get("chat_template_kwargs").is_some() => refuses(
            400,
            "Unrecognized request argument supplied: chat_template_kwargs",
        ),
        () if b.get("temperature").is_some() => refuses(
            400,
            "Unsupported value: 'temperature' does not support 0 with this model.",
        ),
        () if b.get("max_tokens").is_some() => refuses(
            400,
            "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.",
        ),
        () => says("A"),
    })
    .await;
    let rt = s.runtime().await;
    assert_eq!(rt.choose(choice()).await.unwrap().chosen, 70);
    let asked = s.bodies().len();
    rt.choose(choice()).await.unwrap();
    assert_eq!(s.bodies().len(), asked + 1, "the second time it knows");
    // A refusal that nothing helps against ends.
    let s = Service::start(|_| refuses(400, "no")).await;
    assert!(
        s.runtime()
            .await
            .choose(choice())
            .await
            .unwrap_err()
            .to_string()
            .contains("did not answer (error 400): no")
    );
    assert!(s.bodies().len() < 6);
}

#[tokio::test]
async fn the_model_is_the_one_that_is_loaded_now() {
    let s = Service::start(|_| says("A")).await;
    let turbo = TurboLlm::new(&s.base_url).unwrap();
    let first = turbo.model().await.unwrap();
    assert!(first.can_see() && !first.draws_badly());
    assert!(
        Arc::ptr_eq(&first, &turbo.model().await.unwrap()),
        "what was learned about it is kept"
    );
    s.loads(
        json!({"id": "small", "name": "Small", "sees": false, "size_bytes": 2_000_000_000_u64}),
    );
    let second = turbo.model().await.unwrap();
    assert!(!second.can_see() && second.draws_badly() && second.model().name == "Small");
    let look = LocateRequest {
        image: picture(64, 64),
        target: "x".into(),
    };
    assert!(matches!(
        second.locate(look).await,
        Err(dive_core::DiveError::MissingFeature(_))
    ));
    s.loads(Value::Null);
    assert!(turbo.model().await.is_none());
    assert!(
        s.bodies().is_empty(),
        "asking which one it is loads nothing"
    );
}

#[tokio::test]
async fn only_this_computer_is_ever_asked_and_trouble_is_told_in_plain_words() {
    for far in [
        "http://192.168.1.5:6996",
        "https://example.com",
        "http://127.0.0.1.example.com",
    ] {
        assert!(TurboLlm::new(far).is_err(), "{far}");
    }
    let s = Service::start(|_| refuses(503, "No model loaded. Load one in TurboLLM.")).await;
    assert_eq!(
        s.runtime()
            .await
            .choose(choice())
            .await
            .unwrap_err()
            .to_string(),
        "TurboLLM has no model ready: No model loaded. Load one in TurboLLM."
    );
    assert_eq!(s.bodies().len(), 1, "that is not tried again");
    let gone = TurboLlm::new("http://127.0.0.1:9").unwrap();
    assert!(gone.model().await.is_none());
}

#[tokio::test]
async fn qwen_points_in_its_own_way_after_it_has_seen_the_thing() {
    let find = || LocateRequest {
        image: picture(1280, 800),
        target: "the gear".into(),
    };
    let s = Service::start(|b| {
        if wants_scores(b) {
            scored(&[("yes", 0.98), ("no", 0.02)])
        } else {
            says("```json\n[{\"point_2d\": [500, 250")
        }
    })
    .await;
    s.loads(json!({"id": "q", "name": "Q", "sees": true, "family": "qwen35", "size_bytes": 1}));
    let r = s.runtime().await.locate(find()).await.unwrap();
    assert_eq!(r.point.map(|p| (p.x, p.y)), Some((640, 200)));
    assert!(r.present > 0.9);
    let s = Service::start(|_| scored(&[("No", 0.9), ("Yes", 0.1)])).await;
    s.loads(json!({"id": "q", "name": "Q", "sees": true, "family": "qwen35", "size_bytes": 1}));
    assert_eq!(s.runtime().await.locate(find()).await.unwrap().point, None);
    assert_eq!(s.bodies().len(), 1, "what is not there is not looked for");
}

#[tokio::test]
async fn a_place_in_a_picture_is_looked_at_again_from_close_by() {
    let find = || LocateRequest {
        image: picture(1280, 800),
        target: "the gear".into(),
    };
    // It answers from 0 to 1000: the first reading is wrong, the second right.
    let looks = Arc::new(Mutex::new(0));
    let seen = looks.clone();
    let s = Service::start(move |b| {
        if question(b).starts_with("This is a small part") {
            *seen.lock().unwrap() += 1;
            return says(if *seen.lock().unwrap() == 2 {
                "Yes."
            } else {
                "No"
            });
        }
        says("```json\n{\"found\": true, \"x\": 500, \"y\": 500}\n```")
    })
    .await;
    let p = s
        .runtime()
        .await
        .locate(find())
        .await
        .unwrap()
        .point
        .unwrap();
    assert_eq!((p.x, p.y), (640, 400));
    // Not there, or not where it says: then nothing is clicked.
    let s = Service::start(|_| says("{\"found\": false}")).await;
    assert_eq!(s.runtime().await.locate(find()).await.unwrap().point, None);
    let s = Service::start(|b| {
        says(if question(b).starts_with("This is") {
            "No."
        } else {
            "{\"x\": 10, \"y\": 10}"
        })
    })
    .await;
    let r = s.runtime().await.locate(find()).await.unwrap();
    assert_eq!((r.point, r.present), (None, 0.0));
}

#[tokio::test]
async fn an_answer_comes_piece_by_piece_and_without_the_thinking() {
    let s = Service::start(|b| {
        assert_eq!(b["stream"], true);
        let piece = |t: &str| {
            format!(
                "data: {}\n\n",
                json!({"choices": [{"delta": {"content": t}}]})
            )
        };
        (
            200,
            format!(
                ": hello\n\n{}{}{}data: {}\n\ndata: [DONE]\n\n",
                piece("<think>hm"),
                piece("</think>\n\nIt is "),
                piece("14."),
                json!({"choices": [], "usage": {"prompt_tokens": 5, "completion_tokens": 7}})
            ),
        )
    })
    .await;
    let (to, mut from) = tokio::sync::mpsc::unbounded_channel();
    let stats = s
        .runtime()
        .await
        .generate(
            TextRequest {
                system: Some("Be brief.".into()),
                ..TextRequest::new("How warm?")
            },
            to,
        )
        .await
        .unwrap();
    let mut said = String::new();
    while let Some(t) = from.recv().await {
        said.push_str(&t);
    }
    assert_eq!((said.as_str(), stats.output_tokens), ("It is 14.", Some(7)));
}

#[tokio::test]
async fn speech_goes_to_turbollms_own_voice_service() {
    let ready = Arc::new(Mutex::new(true));
    let is = ready.clone();
    let service = Service::start(move |body| {
        let body = body.as_str().unwrap_or_default();
        if body.contains("RIFFbad") {
            (
                400,
                json!({"error": {"code": "x", "message": "It is not sound."}}).to_string(),
            )
        } else if body.contains("RIFF") {
            (
                200,
                json!({"text": " Click Save. ", "tookMs": 3}).to_string(),
            )
        } else {
            (
                200,
                json!({"stt": {"available": *is.lock().unwrap()}, "more": 1}).to_string(),
            )
        }
    })
    .await;
    let turbo = TurboLlm::new(&service.base_url).unwrap();
    assert!(turbo.hears().await);
    *ready.lock().unwrap() = false;
    assert!(!turbo.hears().await);
    assert_eq!(
        turbo.words(b"RIFF1234".to_vec()).await.unwrap(),
        "Click Save."
    );
    assert_eq!(
        turbo.words(b"RIFFbad".to_vec()).await.unwrap_err(),
        "It is not sound."
    );
    let asked = service.asked.lock().unwrap().clone();
    assert!(asked[2].0.starts_with("POST /api/v1/voice/transcribe "));
    let form = asked[2].2.as_str().unwrap();
    assert!(form.contains("name=\"file\"") && form.contains("audio/wav"));
    // Nobody there.
    let nobody = TurboLlm::new("http://127.0.0.1:9").unwrap();
    assert!(!nobody.hears().await);
    assert!(nobody.words(vec![1]).await.unwrap_err().contains("type it"));
}
