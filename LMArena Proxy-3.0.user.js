// ==UserScript==
// @name         LMArena Proxy Backup
// @namespace    http://tampermonkey.net/
// @version      3.0
// @description  Simple proxy for LMArena - text chat only
// @author       Your Name
// @match        https://lmarena.ai/*
// @match        https://*.lmarena.ai/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=lmarena.ai
// @connect      localhost
// @connect      127.0.0.1
// @grant        none
// @run-at       document-end
// ==/UserScript==

(function () {
    'use strict';

    const SERVER_URL = "ws://localhost:5102/ws";
    let socket;
    let isCaptureModeActive = false;

    // UUIDv7 generator (time-based UUID)
    function uuidv7() {
        const timestamp = Date.now();

        // 48-bit timestamp in milliseconds
        const timestampHex = timestamp.toString(16).padStart(12, '0');

        // 12 bits of randomness for sub-millisecond precision
        const rand_a = Math.floor(Math.random() * 4096); // 0x1000

        // 62 bits of randomness (split into parts to avoid precision loss)
        const rand_b_1 = Math.floor(Math.random() * 16384); // 14 bits (0x4000)
        const rand_b_2 = Math.floor(Math.random() * 65536); // 16 bits (0x10000)
        const rand_b_3 = Math.floor(Math.random() * 65536); // 16 bits (0x10000)
        const rand_b_4 = Math.floor(Math.random() * 65536); // 16 bits (0x10000)

        // Format: xxxxxxxx-xxxx-7xxx-yxxx-xxxxxxxxxxxx
        // where y is 8, 9, A, or B (variant bits = 10)
        return (
            timestampHex.substring(0, 8) + '-' +
            timestampHex.substring(8, 12) + '-' +
            '7' + rand_a.toString(16).padStart(3, '0') + '-' +
            ((rand_b_1 & 0x3fff) | 0x8000).toString(16).padStart(4, '0') + '-' +
            (rand_b_2.toString(16).padStart(4, '0') +
             rand_b_3.toString(16).padStart(4, '0') +
             rand_b_4.toString(16).padStart(4, '0'))
        );
    }

    function connect() {
        console.log(`[LMArena Proxy] Connecting to ${SERVER_URL}...`);
        socket = new WebSocket(SERVER_URL);

        socket.onopen = () => {
            console.log("[LMArena Proxy] ✅ Connected");
            document.title = "✅ " + document.title;
        };

        socket.onmessage = async (event) => {
            try {
                const message = JSON.parse(event.data);

                if (message.command) {
                    console.log(`[LMArena Proxy] Command: ${message.command}`);

                    if (message.command === 'refresh' || message.command === 'reconnect') {
                        location.reload();
                    } else if (message.command === 'activate_id_capture') {
                        console.log("[LMArena Proxy] ✅ ID capture mode activated");
                        isCaptureModeActive = true;
                        document.title = "🎯 " + document.title;
                    } else if (message.command === 'send_page_source') {
                        console.log("[LMArena Proxy] Sending page source...");
                        sendPageSource();
                    }
                    return;
                }

                const { request_id, payload } = message;

                if (!request_id || !payload) {
                    console.error("[LMArena Proxy] Invalid message:", message);
                    return;
                }

                console.log(`[LMArena Proxy] Request ${request_id.substring(0, 8)}`);
                await handleRequest(request_id, payload);

            } catch (error) {
                console.error("[LMArena Proxy] Error:", error);
            }
        };

        socket.onclose = () => {
            console.warn("[LMArena Proxy] Disconnected. Reconnecting in 5s...");
            if (document.title.startsWith("✅ ")) {
                document.title = document.title.substring(2);
            }
            setTimeout(connect, 5000);
        };

        socket.onerror = (error) => {
            console.error("[LMArena Proxy] Error:", error);
            socket.close();
        };
    }

    async function handleRequest(requestId, payload) {
        const { message_templates, target_model_id, session_id, message_id } = payload;

        if (!session_id || !message_id) {
            const errorMsg = "Session IDs missing. Please run setup again.";
            console.error(`[LMArena Proxy] ${errorMsg}`);
            sendToServer(requestId, { error: errorMsg });
            sendToServer(requestId, "[DONE]");
            return;
        }

        if (!message_templates || message_templates.length === 0) {
            const errorMsg = "No messages to send.";
            console.error(`[LMArena Proxy] ${errorMsg}`);
            sendToServer(requestId, { error: errorMsg });
            sendToServer(requestId, "[DONE]");
            return;
        }

        const apiUrl = `/nextjs-api/stream/create-evaluation`;

        // Generate evaluation ID FIRST - all message IDs must come AFTER this
        const evaluationId = uuidv7();

        // Small delay to ensure message IDs have later timestamps
        await new Promise(resolve => setTimeout(resolve, 45));

        const newMessages = [];
        let lastMsgId = null;

        for (let i = 0; i < message_templates.length; i++) {
            const template = message_templates[i];
            const currentMsgId = uuidv7();
            const parentIds = lastMsgId ? [lastMsgId] : [];

            // use status from template if provided, otherwise default behavior
            const status = template.status || ((i === message_templates.length - 1) ? 'pending' : 'success');

            // pending assistant messages need modelId to trigger generation
            const modelId = (status === 'pending' && template.role === 'assistant') ? target_model_id : null;

            newMessages.push({
                role: template.role,
                content: template.content,
                id: currentMsgId,
                evaluationId: null,
                evaluationSessionId: session_id,
                parentMessageIds: parentIds,
                experimental_attachments: [],
                failureReason: null,
                metadata: {},
                modelId: modelId,
                participantPosition: template.participantPosition || "a",
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                status: status,
            });
            lastMsgId = currentMsgId;
        }

        // Get recaptcha token from window (if available)
        const recaptchaToken = window.recaptchaToken || "";

        // Last message should be user message for userMessageId
        const lastUserMsgId = newMessages.filter(m => m.role === 'user').slice(-1)[0]?.id || uuidv7();
        const lastAssistantMsgId = uuidv7();

        const body = {
            id: evaluationId,
            mode: "direct",
            modality: "chat",
            modelAId: target_model_id,
            modelAMessageId: lastAssistantMsgId,
            userMessageId: lastUserMsgId,
            recaptchaV3Token: recaptchaToken,
            messages: newMessages,
        };

        console.log("[LMArena Proxy] Sending to LMArena API");

        window.isProxyRequest = true;
        try {
            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'text/plain;charset=UTF-8',
                    'Accept': '*/*',
                },
                body: JSON.stringify(body),
                credentials: 'include'
            });

            if (!response.ok || !response.body) {
                const errorBody = await response.text();
                throw new Error(`Response error: ${response.status}. ${errorBody}`);
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();

            while (true) {
                const { value, done } = await reader.read();
                if (done) {
                    console.log(`[LMArena Proxy] ✅ Request ${requestId.substring(0, 8)} complete`);
                    sendToServer(requestId, "[DONE]");
                    break;
                }
                const chunk = decoder.decode(value);
                sendToServer(requestId, chunk);
            }

        } catch (error) {
            console.error(`[LMArena Proxy] ❌ Error:`, error);
            sendToServer(requestId, { error: error.message });
        } finally {
            window.isProxyRequest = false;
        }
    }

    function sendToServer(requestId, data) {
        if (socket && socket.readyState === WebSocket.OPEN) {
            const message = {
                request_id: requestId,
                data: data
            };
            socket.send(JSON.stringify(message));
        } else {
            console.error("[LMArena Proxy] Cannot send data - not connected");
        }
    }

    // intercept fetch to capture session ids and recaptcha tokens
    const originalFetch = window.fetch;
    window.fetch = function(...args) {
        const urlArg = args[0];
        let urlString = '';

        if (urlArg instanceof Request) {
            urlString = urlArg.url;
        } else if (urlArg instanceof URL) {
            urlString = urlArg.href;
        } else if (typeof urlArg === 'string') {
            urlString = urlArg;
        }

        // Capture recaptcha token from create-evaluation requests
        if (urlString && urlString.includes('/create-evaluation') && !window.isProxyRequest) {
            try {
                const options = args[1];
                if (options && options.body) {
                    const body = JSON.parse(options.body);
                    if (body.recaptchaV3Token) {
                        window.recaptchaToken = body.recaptchaV3Token;
                        console.log("[LMArena Proxy] Captured recaptcha token");
                    }
                }
            } catch (e) {}
        }

        if (urlString) {
            const match = urlString.match(/\/nextjs-api\/stream\/retry-evaluation-session-message\/([a-f0-9-]+)\/messages\/([a-f0-9-]+)/);

            if (match && !window.isProxyRequest && isCaptureModeActive) {
                const sessionId = match[1];
                const messageId = match[2];
                console.log(`[LMArena Proxy] 🎯 Captured IDs!`);

                isCaptureModeActive = false;
                if (document.title.startsWith("🎯 ")) {
                    document.title = document.title.substring(2);
                }

                fetch('http://127.0.0.1:5103/update', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sessionId, messageId })
                })
                .then(response => {
                    if (!response.ok) throw new Error(`Status: ${response.status}`);
                    console.log(`[LMArena Proxy] ✅ IDs sent to server`);
                })
                .catch(err => {
                    console.error('[LMArena Proxy] Error sending IDs:', err.message);
                });
            }
        }

        return originalFetch.apply(this, args);
    };

    async function sendPageSource() {
        try {
            const htmlContent = document.documentElement.outerHTML;
            await fetch('http://localhost:5102/internal/update_models', {
                method: 'POST',
                headers: {
                    'Content-Type': 'text/html; charset=utf-8'
                },
                body: htmlContent
            });
            console.log("[LMArena Proxy] Page source sent");
        } catch (e) {
            console.error("[LMArena Proxy] Error sending page source:", e);
        }
    }

    console.log("========================================");
    console.log("  LMArena Proxy v3.0");
    console.log("  Connected to: ws://localhost:5102");
    console.log("========================================");

    connect();

})();
