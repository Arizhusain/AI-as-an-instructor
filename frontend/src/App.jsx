import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import { GeminiLiveAPI, MultimodalLiveResponseType } from "./lib/geminilive.js";
import {
  AudioStreamer,
  VideoStreamer,
  ScreenCapture,
  AudioPlayer,
} from "./lib/mediaUtils.js";
import { tokenApiUrl, apiUrl } from "./lib/apiBase.js";
import { mergeTranscriptionChunk } from "./lib/mergeTranscriptionChunk.js";
import {
  ShowAlertTool,
  AddCSSStyleTool,
  QueryMemoryTool,
} from "./lib/tools.js";

export default function App() {
  const videoPreviewRef = useRef(null);
  const clientRef = useRef(null);
  const audioStreamerRef = useRef(null);
  const videoStreamerRef = useRef(null);
  const screenCaptureRef = useRef(null);
  const audioPlayerRef = useRef(null);

  const [model, setModel] = useState("gemini-3.1-flash-live-preview");
  const [systemInstructions, setSystemInstructions] = useState(
    "You are a helpful assistant. Be concise and friendly."
  );
  const [enableInputTranscription, setEnableInputTranscription] =
    useState(true);
  const [enableOutputTranscription, setEnableOutputTranscription] =
    useState(true);
  const [enableGrounding, setEnableGrounding] = useState(false);
  const [enableAlertTool, setEnableAlertTool] = useState(true);
  const [enableCssStyleTool, setEnableCssStyleTool] = useState(true);
  const [enableMemoryTool, setEnableMemoryTool] = useState(true);
  const [voiceName, setVoiceName] = useState("Puck");
  const [temperature, setTemperature] = useState(1.0);
  const [disableActivityDetection, setDisableActivityDetection] =
    useState(false);
  const [silenceDuration, setSilenceDuration] = useState(500);
  const [prefixPadding, setPrefixPadding] = useState(500);
  const [endSpeechSensitivity, setEndSpeechSensitivity] = useState(
    "END_SENSITIVITY_UNSPECIFIED"
  );
  const [startSpeechSensitivity, setStartSpeechSensitivity] = useState(
    "START_SENSITIVITY_UNSPECIFIED"
  );
  const [activityHandling, setActivityHandling] = useState(
    "ACTIVITY_HANDLING_UNSPECIFIED"
  );

  const [connectionStatus, setConnectionStatus] =
    useState("Not connected");
  const [debugInfo, setDebugInfo] = useState("Ready to connect...");
  const [setupJson, setSetupJson] = useState(null);

  const [audioDevices, setAudioDevices] = useState([]);
  const [videoDevices, setVideoDevices] = useState([]);
  const [micId, setMicId] = useState("");
  const [cameraId, setCameraId] = useState("");

  const [volume, setVolume] = useState(80);
  const [messages, setMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");

  const turnUserTextRef = useRef("");
  const turnAssistantTextRef = useRef("");
  const enableMemoryToolRef = useRef(enableMemoryTool);

  const [audioStreaming, setAudioStreaming] = useState(false);
  const [videoStreaming, setVideoStreaming] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);

  const addMessage = useCallback((text, type, append = false) => {
    setMessages((prev) => {
      if (append && prev.length > 0) {
        const last = prev[prev.length - 1];
        if (last.type === type) {
          return [
            ...prev.slice(0, -1),
            { ...last, text: last.text + text },
          ];
        }
      }
      return [...prev, { id: crypto.randomUUID(), text, type }];
    });
  }, []);

  const populateMediaDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioDevices(devices.filter((d) => d.kind === "audioinput"));
      setVideoDevices(devices.filter((d) => d.kind === "videoinput"));
    } catch (error) {
      console.error("Error enumerating devices:", error);
    }
  }, []);

  useEffect(() => {
    populateMediaDevices();
    setDebugInfo("Application initialized");
  }, [populateMediaDevices]);

  useEffect(() => {
    enableMemoryToolRef.current = enableMemoryTool;
  }, [enableMemoryTool]);

  useEffect(() => {
    if (!localStorage.getItem("gemini_mem0_user_id")) {
      localStorage.setItem("gemini_mem0_user_id", crypto.randomUUID());
    }
  }, []);

  const flushTurnToMemory = useCallback(async (userText, assistantText) => {
    const uid = localStorage.getItem("gemini_mem0_user_id");
    if (!uid) return;
    const headers = { "Content-Type": "application/json" };
    const secret = import.meta.env.VITE_MEM0_API_SECRET;
    if (secret) {
      headers["X-Mem0-Api-Secret"] = secret;
    }
    try {
      const r = await fetch(apiUrl("/api/memory/add"), {
        method: "POST",
        headers,
        body: JSON.stringify({
          messages: [
            { role: "user", content: userText },
            { role: "assistant", content: assistantText },
          ],
          user_id: uid,
          metadata: { category: "live_session" },
        }),
      });
      if (!r.ok) {
        console.warn("Mem0 add failed:", await r.text());
      }
    } catch (e) {
      console.warn("Mem0 add error:", e);
    }
  }, []);

  useEffect(() => {
    const v = volume / 100;
    if (audioPlayerRef.current) {
      audioPlayerRef.current.setVolume(v);
    }
  }, [volume]);

  const disconnect = useCallback(() => {
    const client = clientRef.current;
    clientRef.current = null;
    if (client?.webSocket) {
      const ws = client.webSocket;
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      ws.close();
    }

    if (audioStreamerRef.current) {
      audioStreamerRef.current.stop();
      audioStreamerRef.current = null;
    }
    if (videoStreamerRef.current) {
      videoStreamerRef.current.stop();
      videoStreamerRef.current = null;
    }
    if (screenCaptureRef.current) {
      screenCaptureRef.current.stop();
      screenCaptureRef.current = null;
    }

    if (audioPlayerRef.current) {
      audioPlayerRef.current.destroy();
      audioPlayerRef.current = null;
    }

    turnUserTextRef.current = "";
    turnAssistantTextRef.current = "";

    setAudioStreaming(false);
    setVideoStreaming(false);
    setScreenSharing(false);
    setConnectionStatus("Disconnected");
    setSetupJson(null);

    if (videoPreviewRef.current) {
      videoPreviewRef.current.hidden = true;
      videoPreviewRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => () => disconnect(), [disconnect]);

  const connect = async () => {
    disconnect();
    try {
      setConnectionStatus("Fetching ephemeral token...");

      const response = await fetch(tokenApiUrl(), { method: "POST" });
      if (!response.ok) {
        throw new Error(`Failed to fetch token: ${response.statusText}`);
      }
      const { token } = await response.json();

      setConnectionStatus("Connecting...");

      const client = new GeminiLiveAPI(token, model);
      clientRef.current = client;

      if (!localStorage.getItem("gemini_mem0_user_id")) {
        localStorage.setItem("gemini_mem0_user_id", crypto.randomUUID());
      }

      let effectiveInstructions = systemInstructions;
      if (enableMemoryTool && !enableGrounding) {
        effectiveInstructions =
          "When helpful, call query_memory to retrieve past facts about this user from Mem0. Use filters implicitly via the tool (same user).\n\n" +
          effectiveInstructions;
      }
      client.systemInstructions = effectiveInstructions;
      client.inputAudioTranscription = enableInputTranscription;
      client.outputAudioTranscription = enableOutputTranscription;
      client.googleGrounding = enableGrounding;
      client.responseModalities = ["AUDIO"];
      client.voiceName = voiceName;
      client.temperature = parseFloat(String(temperature));

      client.automaticActivityDetection = {
        disabled: disableActivityDetection,
        silence_duration_ms: parseInt(String(silenceDuration), 10),
        prefix_padding_ms: parseInt(String(prefixPadding), 10),
        end_of_speech_sensitivity: endSpeechSensitivity,
        start_of_speech_sensitivity: startSpeechSensitivity,
      };

      client.activityHandling = activityHandling;

      if (!enableGrounding) {
        if (enableAlertTool) {
          client.addFunction(new ShowAlertTool());
          console.log("✅ Alert tool enabled");
        }
        if (enableCssStyleTool) {
          client.addFunction(new AddCSSStyleTool());
          console.log("✅ CSS style tool enabled");
        }
        if (enableMemoryTool) {
          client.addFunction(new QueryMemoryTool());
          console.log("✅ query_memory (Mem0) enabled");
        }
      } else {
        console.log(
          "⚠️ Custom tools disabled due to Google grounding being enabled"
        );
      }

      const audioPlayer = new AudioPlayer();
      audioPlayerRef.current = audioPlayer;
      await audioPlayer.init();

      const handleMessage = (message) => {
        setDebugInfo(`Message: ${message.type}`);

        switch (message.type) {
          case MultimodalLiveResponseType.TEXT:
            addMessage(message.data, "assistant");
            break;

          case MultimodalLiveResponseType.AUDIO:
            if (audioPlayerRef.current) {
              audioPlayerRef.current.play(message.data);
            }
            break;

          case MultimodalLiveResponseType.INPUT_TRANSCRIPTION:
            console.log("Input transcription:", message.data);
            if (message.data.text) {
              turnUserTextRef.current = mergeTranscriptionChunk(
                turnUserTextRef.current,
                message.data.text
              );
            }
            if (!message.data.finished) {
              addMessage(message.data.text, "user-transcript", true);
            }
            break;

          case MultimodalLiveResponseType.OUTPUT_TRANSCRIPTION:
            console.log("Output transcription:", message.data);
            if (message.data.text) {
              turnAssistantTextRef.current = mergeTranscriptionChunk(
                turnAssistantTextRef.current,
                message.data.text
              );
            }
            if (!message.data.finished) {
              addMessage(message.data.text, "assistant", true);
            }
            break;

          case MultimodalLiveResponseType.SETUP_COMPLETE:
            console.log("Setup complete:", message.data);
            addMessage("Ready!", "system");
            if (clientRef.current?.lastSetupMessage) {
              setSetupJson(
                JSON.stringify(clientRef.current.lastSetupMessage, null, 2)
              );
            }
            break;

          case MultimodalLiveResponseType.TOOL_CALL: {
            console.log("🛠️ Tool call received: ", message.data);
            void (async () => {
              const client = clientRef.current;
              if (!client) return;
              const functionCalls = message.data.functionCalls;
              const functionResponses = [];
              for (let index = 0; index < functionCalls.length; index++) {
                const functionCall = functionCalls[index];
                const functionName = functionCall.name;
                const functionCallId = functionCall.id;
                const parameters = functionCall.args;
                console.log(
                  `Calling function ${functionName} with parameters: ${JSON.stringify(
                    parameters
                  )}`
                );
                try {
                  let result = client.callFunction(functionName, parameters);
                  result = await Promise.resolve(result);
                  functionResponses.push({
                    id: functionCallId,
                    name: functionName,
                    response: { result: result ?? "ok" },
                  });
                } catch (err) {
                  console.error(`Error calling function ${functionName}:`, err);
                  functionResponses.push({
                    id: functionCallId,
                    name: functionName,
                    response: { error: err.message },
                  });
                }
              }
              client.sendToolResponse(functionResponses);
            })();
            break;
          }

          case MultimodalLiveResponseType.TURN_COMPLETE:
            console.log("Turn complete:", message.data);
            setDebugInfo("Turn complete");
            {
              const u = (turnUserTextRef.current || "").trim();
              const a = (turnAssistantTextRef.current || "").trim();
              turnUserTextRef.current = "";
              turnAssistantTextRef.current = "";
              if (enableMemoryToolRef.current && u && a) {
                void flushTurnToMemory(u, a);
              }
            }
            break;

          case MultimodalLiveResponseType.INTERRUPTED:
            console.log("Interrupted");
            turnUserTextRef.current = "";
            turnAssistantTextRef.current = "";
            addMessage("[Interrupted]", "system");
            if (audioPlayerRef.current) {
              audioPlayerRef.current.interrupt();
            }
            break;

          default:
            break;
        }
      };

      client.onReceiveResponse = handleMessage;
      client.onError = (error) => {
        console.error("Error:", error);
        setConnectionStatus("Error: " + error);
        setDebugInfo("Error: " + error);
      };
      client.onOpen = () => {
        setConnectionStatus("Connected");
      };
      client.onClose = () => {
        setConnectionStatus("Disconnected");
        disconnect();
      };

      await client.connect();

      audioStreamerRef.current = new AudioStreamer(client);
      videoStreamerRef.current = new VideoStreamer(client);
      screenCaptureRef.current = new ScreenCapture(client);

      setDebugInfo("Connected successfully");
    } catch (error) {
      console.error("Connection failed:", error);
      setConnectionStatus("Connection failed: " + error.message);
      setDebugInfo("Error: " + error.message);
      clientRef.current = null;
    }
  };

  const toggleAudio = async () => {
    if (!audioStreaming) {
      try {
        if (!audioStreamerRef.current && clientRef.current) {
          audioStreamerRef.current = new AudioStreamer(clientRef.current);
        }
        if (audioStreamerRef.current) {
          await audioStreamerRef.current.start(micId || null);
          setAudioStreaming(true);
          addMessage("[Microphone on]", "system");
        } else {
          addMessage("[Connect to Gemini first]", "system");
        }
      } catch (error) {
        addMessage("[Audio error: " + error.message + "]", "system");
      }
    } else {
      if (audioStreamerRef.current) {
        audioStreamerRef.current.stop();
      }
      setAudioStreaming(false);
      addMessage("[Microphone off]", "system");
    }
  };

  const toggleVideo = async () => {
    if (!videoStreaming) {
      try {
        if (!videoStreamerRef.current && clientRef.current) {
          videoStreamerRef.current = new VideoStreamer(clientRef.current);
        }
        if (videoStreamerRef.current) {
          const video = await videoStreamerRef.current.start({
            fps: 1,
            width: 640,
            height: 480,
            deviceId: cameraId || null,
          });
          setVideoStreaming(true);
          if (videoPreviewRef.current) {
            videoPreviewRef.current.srcObject = video.srcObject;
            videoPreviewRef.current.hidden = false;
          }
          addMessage("[Camera on]", "system");
        } else {
          addMessage("[Connect to Gemini first]", "system");
        }
      } catch (error) {
        addMessage("[Video error: " + error.message + "]", "system");
      }
    } else {
      if (videoStreamerRef.current) {
        videoStreamerRef.current.stop();
      }
      setVideoStreaming(false);
      if (videoPreviewRef.current && !screenSharing) {
        videoPreviewRef.current.srcObject = null;
        videoPreviewRef.current.hidden = true;
      }
      addMessage("[Camera off]", "system");
    }
  };

  const toggleScreen = async () => {
    if (!screenSharing) {
      try {
        if (!screenCaptureRef.current && clientRef.current) {
          screenCaptureRef.current = new ScreenCapture(clientRef.current);
        }
        if (screenCaptureRef.current) {
          const video = await screenCaptureRef.current.start({
            fps: 0.5,
            onShareEnd: () => {
              screenCaptureRef.current = null;
              setScreenSharing(false);
              if (!videoStreaming && videoPreviewRef.current) {
                videoPreviewRef.current.srcObject = null;
                videoPreviewRef.current.hidden = true;
              }
            },
          });
          setScreenSharing(true);
          if (videoPreviewRef.current) {
            videoPreviewRef.current.srcObject = video.srcObject;
            videoPreviewRef.current.hidden = false;
          }
          addMessage("[Screen sharing on]", "system");
        } else {
          addMessage("[Connect to Gemini first]", "system");
        }
      } catch (error) {
        addMessage("[Screen share error: " + error.message + "]", "system");
      }
    } else {
      if (screenCaptureRef.current) {
        screenCaptureRef.current.stop();
      }
      setScreenSharing(false);
      if (!videoStreaming && videoPreviewRef.current) {
        videoPreviewRef.current.srcObject = null;
        videoPreviewRef.current.hidden = true;
      }
      addMessage("[Screen sharing off]", "system");
    }
  };

  const sendMessage = () => {
    const message = chatInput.trim();
    if (!message) return;
    if (clientRef.current) {
      addMessage(message, "user");
      const prev = turnUserTextRef.current.trim();
      turnUserTextRef.current = prev ? `${prev}\n${message}` : message;
      clientRef.current.sendTextMessage(message);
      setChatInput("");
    } else {
      addMessage("[Connect to Gemini first]", "system");
    }
  };

  return (
    <div className="app">
      <h1>Gemini Live API - React</h1>
      <p>
        React + Vite implementation with audio, video, and text streaming
      </p>

      <div className="container">
        <div className="left-column">
          <section>
            <h2>API Configuration</h2>

            <details open>
              <summary>Connection Settings</summary>
              <p>
                Connection will be established directly to the Gemini API
                using an ephemeral token from the backend.
              </p>
              <div>
                <label htmlFor="model">Model ID:</label>
                <br />
                <input
                  id="model"
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="Enter model ID"
                />
              </div>
            </details>

            <br />
            <details open>
              <summary>Gemini Behavior</summary>
              <div>
                <label htmlFor="systemInstructions">System Instructions:</label>
                <br />
                <textarea
                  id="systemInstructions"
                  rows={3}
                  cols={50}
                  value={systemInstructions}
                  onChange={(e) => setSystemInstructions(e.target.value)}
                />
              </div>

              <div>
                <label htmlFor="voiceSelect">Voice:</label>
                <br />
                <select
                  id="voiceSelect"
                  value={voiceName}
                  onChange={(e) => setVoiceName(e.target.value)}
                >
                  <option value="Puck">Puck (Default)</option>
                  <option value="Charon">Charon</option>
                  <option value="Kore">Kore</option>
                  <option value="Fenrir">Fenrir</option>
                  <option value="Aoede">Aoede</option>
                </select>
              </div>

              <div>
                <label htmlFor="temperature">
                  Temperature: <span>{temperature}</span>
                </label>
                <br />
                <input
                  id="temperature"
                  type="range"
                  min={0.1}
                  max={2.0}
                  step={0.1}
                  value={temperature}
                  onChange={(e) =>
                    setTemperature(parseFloat(e.target.value))
                  }
                />
                <br />
                <small>
                  Controls randomness (0.0-2.0]. Higher = more
                  creative/diverse, Lower = more predictable/focused
                </small>
              </div>

              <div>
                <input
                  type="checkbox"
                  id="enableGrounding"
                  checked={enableGrounding}
                  onChange={(e) => setEnableGrounding(e.target.checked)}
                />
                <label htmlFor="enableGrounding">
                  Enable Google grounding (Enabling Google grounding will
                  disable custom tools)
                </label>
              </div>
            </details>

            <br />
            <details>
              <summary>Custom Tools</summary>
              <div>
                <input
                  type="checkbox"
                  id="enableAlertTool"
                  checked={enableAlertTool}
                  onChange={(e) => setEnableAlertTool(e.target.checked)}
                />
                <label htmlFor="enableAlertTool">Show Alert Box</label>
                <span> (Display browser alerts) </span>
              </div>
              <div>
                <input
                  type="checkbox"
                  id="enableCssStyleTool"
                  checked={enableCssStyleTool}
                  onChange={(e) => setEnableCssStyleTool(e.target.checked)}
                />
                <label htmlFor="enableCssStyleTool">Add CSS Style</label>
                <span> (Inject CSS styles into the page) </span>
              </div>
              <div>
                <input
                  type="checkbox"
                  id="enableMemoryTool"
                  checked={enableMemoryTool}
                  onChange={(e) => setEnableMemoryTool(e.target.checked)}
                  disabled={enableGrounding}
                />
                <label htmlFor="enableMemoryTool">
                  Mem0 long-term memory
                </label>
                <span>
                  {" "}
                  (query_memory + save turns; server needs MEM0_API_KEY)
                </span>
              </div>
            </details>

            <br />
            <details>
              <summary>Transcription Settings</summary>
              <div>
                <input
                  type="checkbox"
                  id="enableInputTranscription"
                  checked={enableInputTranscription}
                  onChange={(e) =>
                    setEnableInputTranscription(e.target.checked)
                  }
                />
                <label htmlFor="enableInputTranscription">
                  Enable input transcription (your speech)
                </label>
              </div>
              <div>
                <input
                  type="checkbox"
                  id="enableOutputTranscription"
                  checked={enableOutputTranscription}
                  onChange={(e) =>
                    setEnableOutputTranscription(e.target.checked)
                  }
                />
                <label htmlFor="enableOutputTranscription">
                  Enable output transcription (Gemini responses)
                </label>
              </div>
            </details>

            <br />
            <details>
              <summary>Activity Detection Settings</summary>
              <div>
                <input
                  type="checkbox"
                  id="disableActivityDetection"
                  checked={disableActivityDetection}
                  onChange={(e) =>
                    setDisableActivityDetection(e.target.checked)
                  }
                />
                <label htmlFor="disableActivityDetection">
                  Disable automatic activity detection
                </label>
              </div>
              <div>
                <label htmlFor="silenceDuration">Silence duration (ms):</label>
                <br />
                <input
                  id="silenceDuration"
                  type="number"
                  value={silenceDuration}
                  onChange={(e) =>
                    setSilenceDuration(parseInt(e.target.value, 10) || 0)
                  }
                  min={500}
                  max={10000}
                  step={100}
                />
              </div>
              <div>
                <label htmlFor="prefixPadding">Prefix padding (ms):</label>
                <br />
                <input
                  id="prefixPadding"
                  type="number"
                  value={prefixPadding}
                  onChange={(e) =>
                    setPrefixPadding(parseInt(e.target.value, 10) || 0)
                  }
                  min={0}
                  max={2000}
                  step={100}
                />
              </div>
              <div>
                <label htmlFor="endSpeechSensitivity">
                  End of speech sensitivity:
                </label>
                <br />
                <select
                  id="endSpeechSensitivity"
                  value={endSpeechSensitivity}
                  onChange={(e) => setEndSpeechSensitivity(e.target.value)}
                >
                  <option value="END_SENSITIVITY_UNSPECIFIED">Default</option>
                  <option value="END_SENSITIVITY_HIGH">
                    High (quicker cutoff)
                  </option>
                  <option value="END_SENSITIVITY_LOW">Low (longer wait)</option>
                </select>
              </div>
              <div>
                <label htmlFor="startSpeechSensitivity">
                  Start of speech sensitivity:
                </label>
                <br />
                <select
                  id="startSpeechSensitivity"
                  value={startSpeechSensitivity}
                  onChange={(e) => setStartSpeechSensitivity(e.target.value)}
                >
                  <option value="START_SENSITIVITY_UNSPECIFIED">
                    Default
                  </option>
                  <option value="START_SENSITIVITY_HIGH">
                    High (quicker detection)
                  </option>
                  <option value="START_SENSITIVITY_LOW">
                    Low (more filtering)
                  </option>
                </select>
              </div>
              <div>
                <label htmlFor="activityHandling">Activity Handling:</label>
                <br />
                <select
                  id="activityHandling"
                  value={activityHandling}
                  onChange={(e) => setActivityHandling(e.target.value)}
                >
                  <option value="ACTIVITY_HANDLING_UNSPECIFIED">
                    Default (Interrupts)
                  </option>
                  <option value="START_OF_ACTIVITY_INTERRUPTS">
                    Interrupt (Barge-in)
                  </option>
                  <option value="NO_INTERRUPTION">No Interruption</option>
                </select>
              </div>
            </details>

            <br />
            <div>
              <button type="button" onClick={connect}>
                Connect
              </button>
              <button type="button" onClick={disconnect}>
                Disconnect
              </button>
            </div>
            <br />
            <div>{connectionStatus}</div>
            <br />

            {setupJson && (
              <details open>
                <summary>Setup Message JSON (raw config sent to Gemini API)</summary>
                <pre className="setup-json-display">{setupJson}</pre>
              </details>
            )}
          </section>
        </div>

        <div className="right-column">
          <section>
            <h2>Media Streaming</h2>
            <div className="media-inner">
              <div className="left-column">
                <div style={{ marginBottom: 10 }}>
                  <div style={{ marginBottom: 5 }}>
                    <label htmlFor="micSelect">Microphone:</label>
                    <br />
                    <select
                      id="micSelect"
                      className="device-select"
                      value={micId}
                      onChange={(e) => setMicId(e.target.value)}
                    >
                      <option value="">Default Microphone</option>
                      {audioDevices.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label || `Microphone ${d.deviceId.slice(0, 8)}`}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ marginBottom: 10 }}>
                    <label htmlFor="cameraSelect">Camera:</label>
                    <br />
                    <select
                      id="cameraSelect"
                      className="device-select"
                      value={cameraId}
                      onChange={(e) => setCameraId(e.target.value)}
                    >
                      <option value="">Default Camera</option>
                      {videoDevices.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label || `Camera ${d.deviceId.slice(0, 8)}`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <button type="button" onClick={toggleAudio}>
                    {audioStreaming ? "Stop Audio" : "Start Audio"}
                  </button>
                  <button type="button" onClick={toggleVideo}>
                    {videoStreaming ? "Stop Video" : "Start Video"}
                  </button>
                  <button type="button" onClick={toggleScreen}>
                    {screenSharing ? "Stop Sharing" : "Share Screen"}
                  </button>
                </div>
                <br />
                <div>
                  <label htmlFor="volume">Output volume:</label>
                  <input
                    id="volume"
                    type="range"
                    min={0}
                    max={100}
                    value={volume}
                    onChange={(e) =>
                      setVolume(parseInt(e.target.value, 10))
                    }
                  />
                  <span>{volume}%</span>
                </div>
              </div>
              <div className="right-column">
                <video
                  ref={videoPreviewRef}
                  className="video-preview"
                  autoPlay
                  playsInline
                  muted
                  hidden
                  width={400}
                />
              </div>
            </div>
          </section>

          <section>
            <h2>Chat</h2>
            <div className="chat-container">
              {messages.length === 0 ? (
                <div className="chat-placeholder">
                  Connect to Gemini to start chatting
                </div>
              ) : (
                messages.map((m) => (
                  <div key={m.id} className={m.type}>
                    {m.text}
                  </div>
                ))
              )}
            </div>
            <br />
            <div>
              <input
                type="text"
                placeholder="Type a message..."
                autoComplete="off"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") sendMessage();
                }}
              />
              <button type="button" onClick={sendMessage}>
                Send
              </button>
            </div>
          </section>

          <section>
            <h2>Debug Info</h2>
            <pre>{debugInfo}</pre>
          </section>
        </div>
      </div>
    </div>
  );
}
