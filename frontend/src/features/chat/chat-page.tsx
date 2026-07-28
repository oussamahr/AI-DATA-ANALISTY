"use client";

import { useState, useCallback, useRef, useEffect, memo, useMemo } from "react";
import {
  Bot,
  Send,
  Copy,
  RotateCcw,
  Trash2,
  Download,
  Sparkles,
  BarChart,
  Square,
  ChevronDown,
  ThumbsUp,
  ThumbsDown,
  Clock,
  MessageSquare,
  Edit3,
  Check,
  X,
  User,
  AlertTriangle,
  TrendingUp,
  Code2,
  PieChart,
  Database,
  Boxes,
  Info,
  Plus,
  History,
  PanelRightClose,
  PanelRightOpen,
  BookOpen,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { EmptyState } from "@/components/ui/empty-state";
import { useDatasets } from "@/hooks/use-api";
import { api } from "@/services/api";
import { getErrorMessage } from "@/utils/cn";
import { MarkdownRenderer } from "@/components/ui/markdown-renderer";
import { ThinkingBubble } from "@/components/ui/typing-indicator";
import { useChatScroll } from "@/hooks/use-chat-scroll";

interface SourceRef {
  title: string;
  detail?: string;
}

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  model?: string;
  provider?: string;
  isStreaming?: boolean;
  isClarifying?: boolean;
  timestamp?: Date;
  tokens?: { prompt: number; completion: number };
  reaction?: "up" | "down";
  sources?: SourceRef[];
}

interface SuggestedPrompt {
  label: string;
  prompt: (datasetName: string) => string;
}

const SUGGESTED_PROMPTS: SuggestedPrompt[] = [
  {
    label: "Overview & Summary",
    prompt: (name) => `Give me a comprehensive overview of the ${name} dataset. What are the key columns, data quality issues, and initial insights?`,
  },
  {
    label: "Key Trends",
    prompt: (name) => `What are the main trends and patterns in the ${name} dataset? Identify any seasonality or growth/decline patterns.`,
  },
  {
    label: "Top Performers",
    prompt: (name) => `What are the top 10 items by value in the ${name} dataset? Show me the highest performing categories, products, or regions.`,
  },
  {
    label: "Anomalies & Outliers",
    prompt: (name) => `Detect any anomalies, outliers, or unusual patterns in the ${name} dataset. Are there any potential data quality issues or fraud signals?`,
  },
  {
    label: "Correlations",
    prompt: (name) => `What are the strongest correlations in the ${name} dataset? Which variables are most related to each other?`,
  },
  {
    label: "Data Quality Report",
    prompt: (name) => `Assess the data quality of the ${name} dataset. What are the missing values, duplicates, and inconsistencies?`,
  },
  {
    label: "Forecasting",
    prompt: (name) => `Can you forecast future values for the ${name} dataset? Identify the best time series column and target metric.`,
  },
  {
    label: "Visualization Ideas",
    prompt: (name) => `Recommend the best visualizations for the ${name} dataset. What charts would work well for exploration vs presentation?`,
  },
  {
    label: "SQL Generation",
    prompt: (name) => `Generate a SQL query to find the top 5 categories by total revenue in the ${name} dataset.`,
  },
  {
    label: "Python Analysis",
    prompt: (name) => `Generate Python code to perform exploratory data analysis on the ${name} dataset with visualizations.`,
  },
];

// ─── Memoized Document-style Message ───────────────────────────────
// Perplexity/Notion pattern: assistant = full-width readable block with a
// left accent rule; user = right-aligned quiet pill. Minimal bubbles.

interface ChatMessageProps {
  message: Message;
  index?: number;
  onCopy: (content: string) => void;
  onRegenerate?: (index: number) => void;
  onReaction: (messageId: string, reaction: "up" | "down") => void;
  isLastStreaming?: boolean;
  showSourcesFromDataset?: string | null;
}

const ChatMessage = memo(function ChatMessage({
  message,
  index,
  onCopy,
  onRegenerate,
  onReaction,
  isLastStreaming = false,
  showSourcesFromDataset = null,
}: ChatMessageProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    onCopy(message.content);
  };

  const handleReaction = (reaction: "up" | "down") => {
    onReaction(message.id, reaction);
  };

  const formatTime = (date: Date) => {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };

  const isUser = message.role === "user";
  const sources = message.sources && message.sources.length > 0 ? message.sources : null;

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, ease: "easeOut" }}
      className="w-full"
    >
      {isUser ? (
        <div className="flex justify-end">
          <div className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-muted px-4 py-2.5 text-sm leading-relaxed text-foreground">
            {message.content}
          </div>
        </div>
      ) : (
        <article className="border-l-2 border-accent/40 pl-4">
          <div className="mb-2 flex items-center gap-2 text-xs text-muted">
            <span className="flex size-5 items-center justify-center rounded-full bg-accent/15 text-accent">
              <Bot className="size-3" />
            </span>
            <span className="font-medium text-foreground/80">Assistant</span>
            {message.timestamp && (
              <span className="flex items-center gap-1">
                <Clock className="size-3" />
                {formatTime(message.timestamp)}
              </span>
            )}
            {message.model && <Badge variant="secondary" className="text-[10px]">{message.model}</Badge>}
            {message.provider && <Badge variant="outline" className="text-[10px]">{message.provider}</Badge>}
          </div>

          <div className="text-sm leading-relaxed text-foreground">
            {isLastStreaming && message.content === "" ? (
              <ThinkingBubble />
            ) : (
              <MarkdownRenderer content={message.content} isStreaming={isLastStreaming} />
            )}
          </div>

          {message.isClarifying && !isLastStreaming && (
            <div className="mt-2 flex items-center gap-2 text-xs text-accent">
              <span>❓</span>
              <span>Clarifying question — your next response will help me assist you better</span>
            </div>
          )}

          {/* Sources / citations */}
          {(sources || showSourcesFromDataset) && !isLastStreaming && (
            <div className="mt-3 rounded-lg border border-border bg-muted/20 p-3">
              <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted">
                <BookOpen className="size-3.5" /> Sources
              </p>
              <ul className="space-y-1.5">
                {sources?.map((s, i) => (
                  <li key={i} className="flex items-start gap-2 text-xs">
                    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded bg-accent/15 text-[10px] font-semibold text-accent">
                      {i + 1}
                    </span>
                    <span className="text-foreground/80">{s.title}{s.detail ? ` — ${s.detail}` : ""}</span>
                  </li>
                ))}
                {!sources && showSourcesFromDataset && (
                  <li className="flex items-start gap-2 text-xs">
                    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded bg-accent/15 text-[10px] font-semibold text-accent">
                      1
                    </span>
                    <span className="text-foreground/80">Dataset: {showSourcesFromDataset}</span>
                  </li>
                )}
              </ul>
            </div>
          )}

          {/* Action rail */}
          {!isLastStreaming && (
            <div className="mt-2 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button onClick={handleCopy} className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="Copy">
                    {copied ? <Check className="size-3.5 text-accent" /> : <Copy className="size-3.5" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{copied ? "Copied!" : "Copy"}</TooltipContent>
              </Tooltip>
              {onRegenerate !== undefined && index !== undefined && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button onClick={() => onRegenerate(index)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="Regenerate">
                      <RotateCcw className="size-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>Regenerate</TooltipContent>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button onClick={() => handleReaction("up")} className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-accent" aria-label="Helpful">
                    <ThumbsUp className="size-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Helpful</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button onClick={() => handleReaction("down")} className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-danger" aria-label="Not helpful">
                    <ThumbsDown className="size-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Not helpful</TooltipContent>
              </Tooltip>
              {message.tokens && (
                <span className="ml-1 text-[11px] text-muted">{message.tokens.prompt + message.tokens.completion} tokens</span>
              )}
              {message.reaction && (
                <span className="ml-1 rounded-full border border-border bg-surface px-1.5 py-0.5">
                  {message.reaction === "up" ? <ThumbsUp className="size-3 text-accent" /> : <ThumbsDown className="size-3 text-danger" />}
                </span>
              )}
            </div>
          )}
        </article>
      )}
    </motion.div>
  );
});

// ─── Quick Reply Buttons ────────────────────────────────────────────

const QUICK_REPLIES = [
  "Can you elaborate on that?",
  "Show me the SQL for this",
  "What are the limitations?",
  "Give me a summary",
];

function QuickReplies({ onQuickReply }: { onQuickReply: (text: string) => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      className="mb-2 flex flex-wrap gap-2"
    >
      {QUICK_REPLIES.map((reply) => (
        <Button key={reply} variant="outline" size="sm" className="rounded-full border-dashed text-xs text-muted-foreground hover:text-foreground" onClick={() => onQuickReply(reply)}>
          {reply}
        </Button>
      ))}
    </motion.div>
  );
}

// ─── Chat Page (Perplexity/Notion layout) ──────────────────────────

export function ChatPage() {
  const { data: datasetsData } = useDatasets(1, 100);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingMsg, setStreamingMsg] = useState<Message | null>(null);
  const [prompt, setPrompt] = useState("");
  const [datasetId, setDatasetId] = useState<string>("none");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversationTitle, setConversationTitle] = useState<string>("");
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSuggestions, setShowSuggestions] = useState(true);
  const [showQuickReplies, setShowQuickReplies] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [selectedProvider, setSelectedProvider] = useState<string>("");
  const [messageReactions, setMessageReactions] = useState<Record<string, "up" | "down">>({});
  const [historyOpen, setHistoryOpen] = useState(true);
  const [contextOpen, setContextOpen] = useState(true);
  const [conversations, setConversations] = useState<{ id: string; title: string }[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Mutable ref for streaming state — never causes re-renders
  const streamingRef = useRef({
    msgId: "",
    buffer: "",
    fullContent: "",
    model: undefined as string | undefined,
    provider: undefined as string | undefined,
    convId: undefined as string | undefined,
    rAFId: 0,
    isCancelled: false,
  });

  const { containerRef, showScrollButton, scrollToBottom } = useChatScroll([
    messages.length,
    streamingMsg?.content,
    isStreaming,
  ]);

  useEffect(() => {
    return () => {
      // No rAF scheduling used for progressive streaming
    };
  }, []);

  const flushToState = useCallback(() => {
    const s = streamingRef.current;
    if (s.buffer && !s.isCancelled) {
      setStreamingMsg((prev) => ({
        id: s.msgId,
        role: "assistant",
        content: (prev?.content || "") + s.buffer,
        isStreaming: true,
        model: s.model,
        provider: s.provider,
        timestamp: new Date(),
      }));
      s.buffer = "";
    }
    s.rAFId = 0;
  }, []);

  const addToken = useCallback(
    (token: string) => {
      const s = streamingRef.current;
      s.fullContent += token;
      s.buffer += token;
      if (!s.rAFId) {
        s.rAFId = requestAnimationFrame(flushToState);
      }
    },
    [flushToState],
  );

  const cancelStream = useCallback(() => {
    const s = streamingRef.current;
    s.isCancelled = true;
    if (s.rAFId) {
      cancelAnimationFrame(s.rAFId);
      s.rAFId = 0;
    }
    setStreamingMsg(null);
    if (s.fullContent) {
      setMessages((prev) => [
        ...prev,
        {
          id: s.msgId,
          role: "assistant" as const,
          content: s.fullContent,
          isStreaming: false,
          model: s.model,
          provider: s.provider,
          timestamp: new Date(),
        },
      ]);
    }
    abortControllerRef.current?.abort();
    setIsStreaming(false);
    abortControllerRef.current = null;
  }, []);

  const sendMessageWithContent = useCallback(
    async (content: string) => {
      if (!content.trim() || isStreaming) return;
      if (datasetId === "none") {
        setError("Please select a dataset to chat about");
        return;
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const userMsg: Message = {
        id: crypto.randomUUID(),
        role: "user",
        content: content.trim(),
        timestamp: new Date(),
      };

      const assistantMsgId = crypto.randomUUID();

      const s = streamingRef.current;
      s.msgId = assistantMsgId;
      s.buffer = "";
      s.fullContent = "";
      s.model = undefined;
      s.provider = undefined;
      s.convId = undefined;
      s.rAFId = 0;
      s.isCancelled = false;

      setMessages((prev) => [...prev, userMsg]);
      setStreamingMsg({
        id: assistantMsgId,
        role: "assistant",
        content: "",
        isStreaming: true,
        timestamp: new Date(),
      });
      setIsStreaming(true);
      setShowSuggestions(false);
      setShowQuickReplies(false);
      setError(null);

      let receivedConversationId: string | undefined;
      let receivedModel: string | undefined;
      let receivedProvider: string | undefined;

      try {
        const stream = api.streamChatAboutDataset(
          datasetId,
          userMsg.content,
          conversationId || undefined,
          controller.signal,
          selectedModel || undefined,
          selectedProvider || undefined,
        );

        for await (const chunk of stream) {
          if (controller.signal.aborted || streamingRef.current.isCancelled) break;

          if (chunk.conversation_id && !receivedConversationId) {
            receivedConversationId = chunk.conversation_id;
          }
          if (chunk.model) receivedModel = chunk.model;
          if (chunk.provider) receivedProvider = chunk.provider;

          if (chunk.state === "thinking") continue;

          if (chunk.state === "clarifying") {
            if (chunk.content) addToken(chunk.content);
            if (chunk.done) {
              const finalS = streamingRef.current;
              if (finalS.rAFId) {
                cancelAnimationFrame(finalS.rAFId);
                finalS.rAFId = 0;
              }
              if (finalS.buffer) {
                setStreamingMsg((prev) => ({
                  id: finalS.msgId,
                  role: "assistant",
                  content: (prev?.content || "") + finalS.buffer,
                  isStreaming: false,
                  model: receivedModel || finalS.model,
                  provider: receivedProvider || finalS.provider,
                  isClarifying: true,
                  timestamp: new Date(),
                }));
                finalS.buffer = "";
              }
              setStreamingMsg(null);
              setMessages((prev) => [
                ...prev,
                {
                  id: finalS.msgId,
                  role: "assistant",
                  content: finalS.fullContent,
                  isStreaming: false,
                  model: receivedModel || finalS.model,
                  provider: receivedProvider || finalS.provider,
                  isClarifying: true,
                  timestamp: new Date(),
                },
              ]);
              setShowQuickReplies(true);
              if (!conversationId && receivedConversationId) {
                setConversationId(receivedConversationId);
                void loadConversations();
              }
            }
            continue;
          }

          if (chunk.state === "error") {
            const errS = streamingRef.current;
            if (errS.rAFId) {
              cancelAnimationFrame(errS.rAFId);
              errS.rAFId = 0;
            }
            setStreamingMsg(null);
            setIsStreaming(false);
            setError(chunk.error_detail || "Something went wrong");
            return;
          }

          if (chunk.content) addToken(chunk.content);
          if (chunk.done) break;
        }

        const finalS = streamingRef.current;
        if (!finalS.isCancelled) {
          if (finalS.rAFId) {
            cancelAnimationFrame(finalS.rAFId);
            finalS.rAFId = 0;
          }
          if (finalS.buffer) {
            setStreamingMsg((prev) => ({
              id: finalS.msgId,
              role: "assistant",
              content: (prev?.content || "") + finalS.buffer,
              isStreaming: false,
              model: receivedModel || finalS.model,
              provider: receivedProvider || finalS.provider,
              timestamp: new Date(),
            }));
            finalS.buffer = "";
          }
          setStreamingMsg(null);
          setMessages((prev) => [
            ...prev,
            {
              id: finalS.msgId,
              role: "assistant",
              content: finalS.fullContent,
              isStreaming: false,
              model: receivedModel || finalS.model,
              provider: receivedProvider || finalS.provider,
              timestamp: new Date(),
            },
          ]);
          setShowQuickReplies(true);
          if (!conversationId && receivedConversationId) {
            setConversationId(receivedConversationId);
            void loadConversations();
          }
        }
      } catch (err) {
        if (!streamingRef.current.isCancelled) {
          const errS = streamingRef.current;
          if (errS.rAFId) {
            cancelAnimationFrame(errS.rAFId);
            errS.rAFId = 0;
          }
          setStreamingMsg(null);
          if (errS.fullContent) {
            setMessages((prev) => [
              ...prev,
              {
                id: errS.msgId,
                role: "assistant",
                content: errS.fullContent,
                isStreaming: false,
                model: errS.model,
                provider: errS.provider,
                timestamp: new Date(),
              },
            ]);
          }
          setError(`Stream interrupted: ${getErrorMessage(err)}`);
        }
      } finally {
        setIsStreaming(false);
        abortControllerRef.current = null;
      }
    },
    [datasetId, conversationId, isStreaming, addToken, selectedModel, selectedProvider],
  );

  const regenerateMessage = useCallback(
    async (messageIndex: number) => {
      if (messageIndex === 0 || messageIndex >= messages.length) return;
      const targetMsg = messages[messageIndex];
      if (targetMsg.role !== "assistant") return;

      const userMsgIndex = messages.findIndex((m, i) =>
        i < messageIndex && m.role === "user" &&
        messages.slice(i + 1, messageIndex).every((m) => m.role === "assistant"),
      );
      if (userMsgIndex === -1) return;

      const userMsg = messages[userMsgIndex];
      setMessages((prev) => prev.slice(0, userMsgIndex + 1));
      await sendMessageWithContent(userMsg.content);
    },
    [messages, sendMessageWithContent],
  );

  const copyMessage = useCallback(async (content: string) => {
    await navigator.clipboard.writeText(content);
  }, []);

  const regenerateRef = useRef(regenerateMessage);
  regenerateRef.current = regenerateMessage;

  const handleRegenerate = useCallback((index: number) => {
    regenerateRef.current(index);
  }, []);

  const handleReaction = useCallback((messageId: string, reaction: "up" | "down") => {
    setMessageReactions((prev) => ({ ...prev, [messageId]: reaction }));
  }, []);

  const sendMessage = useCallback(async () => {
    await sendMessageWithContent(prompt);
  }, [sendMessageWithContent, prompt]);

  const handleQuickReply = useCallback((text: string) => {
    sendMessageWithContent(text);
  }, [sendMessageWithContent]);

  const adjustTextareaHeight = () => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`;
    }
  };

  useEffect(() => {
    adjustTextareaHeight();
  }, [prompt]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const clearConversation = () => {
    setMessages([]);
    setStreamingMsg(null);
    setConversationId(null);
    setConversationTitle("");
    setShowSuggestions(true);
    setShowQuickReplies(false);
  };

  const exportConversation = () => {
    const allMessages = streamingMsg ? [...messages, streamingMsg] : messages;
    const exportData = {
      datasetId,
      datasetName: datasetsData?.items?.find((d) => d.id === datasetId)?.name || "Unknown",
      conversationTitle: conversationTitle || `Chat about ${datasetsData?.items?.find((d) => d.id === datasetId)?.name || "dataset"}`,
      exportedAt: new Date().toISOString(),
      messages: allMessages.map((m) => ({
        role: m.role,
        content: m.content,
        model: m.model,
        provider: m.provider,
        timestamp: m.timestamp?.toISOString(),
      })),
    };
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `conversation-${datasetId}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const selectedDataset = datasetsData?.items?.find((d) => d.id === datasetId);

  useEffect(() => {
    if (messages.length === 1 && messages[0].role === "user" && !conversationTitle) {
      const title = messages[0].content.slice(0, 50) + (messages[0].content.length > 50 ? "..." : "");
      setConversationTitle(title);
    }
  }, [messages, conversationTitle]);

  // ── Load conversation history for the selected dataset ──────────
  const loadConversations = useCallback(async () => {
    if (datasetId === "none") {
      setConversations([]);
      return;
    }
    setLoadingHistory(true);
    try {
      const data = await api.listConversations(datasetId);
      setConversations(
        (data ?? []).map((c: any) => ({ id: c.id, title: c.title || "Untitled conversation" })),
      );
    } catch {
      setConversations([]);
    } finally {
      setLoadingHistory(false);
    }
  }, [datasetId]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const openConversation = useCallback(async (id: string) => {
    try {
      const data = await api.getChatHistory(id);
      const loaded: Message[] = (data ?? []).map((m: any) => ({
        id: m.id || crypto.randomUUID(),
        role: m.role,
        content: m.content,
        model: m.model,
        provider: m.provider,
        timestamp: m.timestamp ? new Date(m.timestamp) : undefined,
      }));
      setMessages(loaded);
      setStreamingMsg(null);
      setConversationId(id);
      setShowSuggestions(false);
      setShowQuickReplies(false);
    } catch {
      setError("Failed to load conversation");
    }
  }, []);

  const AI_ACTIONS = [
    { label: "Clean Data", icon: Sparkles, prompt: (n: string) => `Clean the ${n} dataset. Remove duplicates, handle missing values, and fix data types.` },
    { label: "Generate Insights", icon: BarChart, prompt: (n: string) => `Generate insights for the ${n} dataset. Focus on correlations, anomalies, and key patterns.` },
    { label: "Detect Anomalies", icon: AlertTriangle, prompt: (n: string) => `Detect anomalies in the ${n} dataset. Look for outliers, unusual patterns, and potential fraud signals.` },
    { label: "Recommend Charts", icon: PieChart, prompt: (n: string) => `Recommend the best visualizations for the ${n} dataset.` },
    { label: "Forecast", icon: TrendingUp, prompt: (n: string) => `Forecast future trends for the ${n} dataset. Identify the best time series column and target metric.` },
    { label: "Python Pipeline", icon: Code2, prompt: (n: string) => `Generate a Python analysis pipeline for the ${n} dataset with exploratory data analysis and visualizations.` },
  ];

  const isEmpty = messages.length === 0 && !streamingMsg;

  // ── Render ────────────────────────────────────────────────────────
  return (
    <TooltipProvider>
      <div className="page-container flex min-h-0 flex-1 gap-4 overflow-hidden">
        {/* ── Left: conversation history ─────────────────────────── */}
        <AnimatePresence initial={false}>
          {historyOpen && (
            <motion.aside
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 264, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="hidden shrink-0 overflow-hidden md:block"
            >
              <Card className="flex h-full w-[264px] flex-col">
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between">
                    <CardTitle className="flex items-center gap-2 text-base">
                      <History className="size-4 text-accent" /> History
                    </CardTitle>
                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setHistoryOpen(false)}>
                      <PanelRightClose className="size-4" />
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
                  <Button variant="outline" size="sm" className="w-full justify-start gap-2" onClick={clearConversation}>
                    <Plus className="size-4" /> New Chat
                  </Button>
                  <Separator />
                  {loadingHistory ? (
                    <p className="px-1 py-2 text-xs text-muted">Loading…</p>
                  ) : conversations.length === 0 ? (
                    <p className="px-1 py-2 text-xs text-muted">No past conversations for this dataset.</p>
                  ) : (
                    <ul className="space-y-1">
                      {conversations.map((c) => (
                        <li key={c.id}>
                          <button
                            onClick={() => openConversation(c.id)}
                            className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs transition-colors hover:bg-muted ${
                              c.id === conversationId ? "bg-muted font-medium" : ""
                            }`}
                          >
                            <MessageSquare className="size-3.5 shrink-0 text-muted" />
                            <span className="truncate">{c.title}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </motion.aside>
          )}
        </AnimatePresence>

        {/* ── Center: document-style thread ──────────────────────── */}
        <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <CardHeader className="flex shrink-0 flex-row items-center justify-between gap-2 space-y-0 border-b border-border pb-3">
            <div className="flex min-w-0 items-center gap-2">
              {!historyOpen && (
                <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setHistoryOpen(true)}>
                  <History className="size-4" />
                </Button>
              )}
              <div className="min-w-0">
                {conversationTitle && isEditingTitle ? (
                  <div className="flex items-center gap-1">
                    <Input
                      value={conversationTitle}
                      onChange={(e) => setConversationTitle(e.target.value)}
                      className="h-8 text-base font-semibold"
                      autoFocus
                      onBlur={() => setIsEditingTitle(false)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") setIsEditingTitle(false);
                        if (e.key === "Escape") setIsEditingTitle(false);
                      }}
                    />
                    <Button size="sm" variant="ghost" onClick={() => setIsEditingTitle(false)}>
                      <Check className="size-4" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <h1 className="truncate text-lg font-semibold text-foreground">{conversationTitle || "AI Chat"}</h1>
                    {conversationTitle && (
                      <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setIsEditingTitle(true)}>
                        <Edit3 className="size-3.5" />
                      </Button>
                    )}
                  </div>
                )}
                <p className="truncate text-xs text-muted">
                  {selectedDataset ? `Analyzing ${selectedDataset.name}` : "Ask questions about your data in natural language"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {(messages.length > 0 || streamingMsg) && (
                <>
                  <Button variant="ghost" size="sm" onClick={exportConversation} className="gap-1.5">
                    <Download className="size-4" />
                    <span className="hidden sm:inline">Export</span>
                  </Button>
                  <Button variant="outline" size="sm" onClick={clearConversation} className="gap-1.5">
                    <Trash2 className="size-4" />
                    <span className="hidden sm:inline">New</span>
                  </Button>
                </>
              )}
              <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setContextOpen((v) => !v)}>
                {contextOpen ? <PanelRightClose className="size-4" /> : <PanelRightOpen className="size-4" />}
              </Button>
            </div>
          </CardHeader>

          <CardContent className="flex min-h-0 flex-1 flex-col p-0">
            {/* Messages */}
            <div ref={containerRef} className="relative flex-1 overflow-y-auto px-4 py-6 sm:px-8">
              <div className="mx-auto w-full max-w-3xl">
                {isEmpty ? (
                  <EmptyState
                    icon={Bot}
                    title={selectedDataset ? `Analyzing ${selectedDataset.name}` : "How can I help?"}
                    description={
                      selectedDataset
                        ? `Ask about trends, anomalies, or insights in ${selectedDataset.name}.`
                        : "Select a dataset and start asking questions about your data."
                    }
                    action={
                      selectedDataset && showSuggestions ? (
                        <div className="mt-2 w-full max-w-lg">
                          <p className="mb-3 text-left text-xs font-medium uppercase tracking-wide text-muted">
                            Suggested prompts
                          </p>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            {SUGGESTED_PROMPTS.slice(0, 6).map((suggestion, idx) => (
                              <button
                                key={idx}
                                className="flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3.5 py-3 text-left text-sm text-foreground transition-all hover:border-accent/40 hover:bg-accent/5"
                                onClick={() => setPrompt(suggestion.prompt(selectedDataset.name))}
                              >
                                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                                  <Sparkles className="size-3.5" />
                                </span>
                                <span className="truncate">{suggestion.label}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : !selectedDataset ? (
                        <div className="mt-4 flex items-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 px-4 py-2 text-xs text-muted">
                          <Database className="size-4" /> Choose a dataset from the right to begin
                        </div>
                      ) : undefined
                    }
                  />
                ) : (
                  <div className="flex flex-col gap-7">
                    {showQuickReplies && messages.length > 0 && !isStreaming && (
                      <QuickReplies onQuickReply={handleQuickReply} />
                    )}
                    {messages.map((msg, idx) => (
                      <ChatMessage
                        key={msg.id}
                        message={{ ...msg, reaction: messageReactions[msg.id] }}
                        index={idx}
                        onCopy={copyMessage}
                        onRegenerate={handleRegenerate}
                        onReaction={handleReaction}
                        isLastStreaming={false}
                        showSourcesFromDataset={selectedDataset?.name ?? null}
                      />
                    ))}
                    {streamingMsg && (
                      <ChatMessage
                        key={streamingMsg.id}
                        message={streamingMsg}
                        onCopy={copyMessage}
                        onReaction={handleReaction}
                        isLastStreaming={true}
                        showSourcesFromDataset={selectedDataset?.name ?? null}
                      />
                    )}
                  </div>
                )}

                {showScrollButton && (
                  <div className="pointer-events-none sticky bottom-0 flex justify-center">
                    <Button size="sm" variant="secondary" className="pointer-events-auto gap-1.5 rounded-full shadow-lg" onClick={scrollToBottom}>
                      <ChevronDown className="size-4" /> Scroll to bottom
                    </Button>
                  </div>
                )}
                <div className="h-0" />
              </div>
            </div>

            {/* Composer */}
            <div className="border-t border-border bg-surface/60 p-3 sm:p-4">
              <div className="mx-auto w-full max-w-3xl">
                {error && (
                  <div className="mb-3 flex items-center gap-2 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
                    <span className="flex-1">{error}</span>
                    <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setError(null)}>
                      <X className="size-4" />
                    </Button>
                  </div>
                )}
                <div className="flex items-end gap-2 rounded-2xl border border-border bg-background px-2 py-2 shadow-sm transition-colors focus-within:border-accent/40">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0 rounded-full text-muted-foreground hover:text-foreground" onClick={() => setShowSuggestions(!showSuggestions)} disabled={messages.length > 0 || !!streamingMsg}>
                        {showSuggestions ? <Sparkles className="size-5 text-primary" /> : <Sparkles className="size-5" />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">Toggle suggested prompts</TooltipContent>
                  </Tooltip>
                  <Textarea
                    ref={textareaRef}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder={datasetId === "none" ? "Select a dataset first..." : "Ask a question about your data..."}
                    rows={1}
                    className="max-h-[200px] min-h-[40px] flex-1 resize-none border-0 bg-transparent px-1 py-2 shadow-none focus-visible:ring-0"
                    onKeyDown={handleKeyDown}
                    disabled={isStreaming || datasetId === "none"}
                  />
                  <Button
                    size="icon"
                    className="h-9 w-9 shrink-0 rounded-full"
                    onClick={isStreaming ? cancelStream : sendMessage}
                    disabled={!isStreaming && (!prompt.trim() || datasetId === "none")}
                    aria-label={isStreaming ? "Stop generating" : "Send message"}
                  >
                    {isStreaming ? <Square className="size-4 fill-current" /> : <Send className="size-4" />}
                  </Button>
                </div>
                <p className="mt-2 flex items-center justify-center gap-1.5 text-center text-[11px] text-muted">
                  <Info className="size-3" /> AI-generated insights may be inaccurate — verify before making decisions.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ── Right: dataset context ─────────────────────────────── */}
        <AnimatePresence initial={false}>
          {contextOpen && (
            <motion.aside
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 320, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="hidden shrink-0 overflow-hidden lg:block"
            >
              <Card className="flex h-full w-[320px] flex-col overflow-y-auto">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <BarChart className="size-5 text-accent" /> Dataset Context
                  </CardTitle>
                  <CardDescription>The AI uses full dataset context to answer.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-5">
                  <div className="space-y-2">
                    <Label>Dataset</Label>
                    <Select value={datasetId} onValueChange={setDatasetId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select a dataset" />
                      </SelectTrigger>
                      <SelectContent>
                        {(datasetsData?.items ?? []).map((ds) => (
                          <SelectItem key={ds.id} value={ds.id}>
                            <div>
                              <div className="truncate font-medium">{ds.name}</div>
                              <div className="flex items-center gap-2 text-xs text-muted">
                                <span>{ds.row_count?.toLocaleString()} rows</span>
                                <Separator orientation="vertical" className="h-3" />
                                <span>{ds.column_count || "N/A"} cols</span>
                              </div>
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <Label>AI Model</Label>
                    <Select value={selectedModel} onValueChange={setSelectedModel}>
                      <SelectTrigger>
                        <SelectValue placeholder="Auto (default)" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="">Auto (default)</SelectItem>
                        <SelectItem value="gemini-2.0-flash">Gemini 2.0 Flash</SelectItem>
                        <SelectItem value="gemini-2.5-flash">Gemini 2.5 Flash</SelectItem>
                        <SelectItem value="gemini-2.5-pro">Gemini 2.5 Pro</SelectItem>
                        <SelectItem value="llama-3.1-70b-versatile">Llama 3.1 70B (Groq)</SelectItem>
                        <SelectItem value="llama-3.1-8b-instant">Llama 3.1 8B (Groq)</SelectItem>
                        <SelectItem value="gpt-4o">GPT-4o (OpenAI)</SelectItem>
                        <SelectItem value="gpt-4o-mini">GPT-4o Mini (OpenAI)</SelectItem>
                        <SelectItem value="claude-3-5-sonnet-20241022">Claude 3.5 Sonnet (Anthropic)</SelectItem>
                        <SelectItem value="deepseek-chat">DeepSeek Chat</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {selectedDataset && (
                    <div className="space-y-2">
                      <Label>AI Actions</Label>
                      <div className="grid grid-cols-2 gap-2">
                        {AI_ACTIONS.map((action) => {
                          const Icon = action.icon;
                          return (
                            <Button key={action.label} variant="outline" size="sm" className="h-auto justify-start gap-2 py-2 text-xs" onClick={() => sendMessageWithContent(action.prompt(selectedDataset.name))}>
                              <Icon className="size-3.5 shrink-0 text-accent" />
                              {action.label}
                            </Button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {selectedDataset && (
                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-lg border border-border bg-muted/30 p-2.5">
                        <div className="flex items-center gap-1.5 text-[11px] text-muted"><Boxes className="size-3" /> Rows</div>
                        <div className="mt-0.5 text-sm font-semibold">{selectedDataset.row_count?.toLocaleString()}</div>
                      </div>
                      <div className="rounded-lg border border-border bg-muted/30 p-2.5">
                        <div className="flex items-center gap-1.5 text-[11px] text-muted"><Database className="size-3" /> Columns</div>
                        <div className="mt-0.5 text-sm font-semibold">{selectedDataset.column_count || "N/A"}</div>
                      </div>
                      <div className="rounded-lg border border-border bg-muted/30 p-2.5">
                        <div className="text-[11px] text-muted">Size</div>
                        <div className="mt-0.5 text-sm font-semibold">{((selectedDataset.file_size_bytes || 0) / 1024 / 1024).toFixed(1)} MB</div>
                      </div>
                      <div className="rounded-lg border border-border bg-muted/30 p-2.5">
                        <div className="text-[11px] text-muted">Type</div>
                        <div className="mt-0.5 text-sm font-semibold capitalize">{selectedDataset.mime_type?.split("/").pop()?.toUpperCase() ?? "—"}</div>
                      </div>
                    </div>
                  )}

                  <p className="text-xs text-muted">
                    {datasetId === "none" ? "Select a dataset to enable AI chat with full context." : "The AI will analyze your dataset and use its context to answer your questions."}
                  </p>

                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs text-muted">
                    {conversationId && <Badge variant="outline" className="text-xs">Active: {conversationId.slice(0, 8)}…</Badge>}
                    {messages.length > 0 && (
                      <span className="flex items-center gap-1"><MessageSquare className="size-3" />{messages.length} messages</span>
                    )}
                  </div>
                </CardContent>
              </Card>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>
    </TooltipProvider>
  );
}
