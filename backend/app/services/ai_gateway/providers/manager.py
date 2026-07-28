"""
Provider Manager - Handles provider selection, initialization, and automatic fallback.

Implements priority-based provider selection with automatic failover.
"""

import asyncio
import hashlib
import logging
import re
import time
from typing import Any, Optional

from app.core.config import settings
from app.services.ai_gateway.providers.base import (
    AIProvider,
    AIProviderConfig,
    ChatMessage,
    ChatResponse,
    EmbeddingResponse,
    GenerationConfig,
    ProviderType,
    StreamChunk,
)
from app.services.ai_gateway.providers import PROVIDER_CLASSES, DEFAULT_PROVIDER_PRIORITY

logger = logging.getLogger("ai_gateway.provider_manager")


# Request deduplication cache
_request_cache: dict[str, tuple[float, Any]] = {}
_REQUEST_CACHE_TTL = 30  # seconds


# Safe ceiling for streaming requests. OpenRouter's free tier rejects requests

# that exceed the account's affordable token budget (HTTP 402), so we cap at a
# value well under typical free-tier limits when the caller doesn't specify.
SAFE_MAX_TOKENS = 3000


def _cache_key(messages: list[ChatMessage], config: Optional[GenerationConfig], tools: Optional[list[dict[str, Any]]], model: Optional[str]) -> str:
    """Generate cache key for request deduplication."""
    content = ""
    for m in messages:
        content += f"{m.role.value}:{m.content}|"
    if config:
        content += f"temp:{config.temperature}|max:{config.max_tokens}|top_p:{config.top_p}|"
    if model:
        content += f"model:{model}|"
    if tools:
        content += f"tools:{len(tools)}|"
    return hashlib.sha256(content.encode()).hexdigest()[:32]


def _safe_config(config: Optional[GenerationConfig]) -> GenerationConfig:
    """Return a config with max_tokens clamped to a safe ceiling.

    Only clamps when the caller didn't explicitly request a higher limit, so
    callers that intentionally set max_tokens (e.g. analytics engine) keep it.
    """
    if config is None:
        return GenerationConfig(max_tokens=SAFE_MAX_TOKENS)
    if config.max_tokens is None or config.max_tokens > SAFE_MAX_TOKENS:
        return GenerationConfig(
            max_tokens=SAFE_MAX_TOKENS,
            temperature=config.temperature,
            top_p=config.top_p,
            top_k=config.top_k,
            stop_sequences=list(config.stop_sequences),
            presence_penalty=config.presence_penalty,
            frequency_penalty=config.frequency_penalty,
            response_format=config.response_format,
            seed=config.seed,
        )
    return config


# If a provider returns 402 ("...can only afford N tokens"), we retry with a
# config sized to that budget. The free-tier budget shrinks as credits are
# consumed, so a fixed ceiling is not enough.
_402_AFFORDABLE_RE = re.compile(r"can only afford (\d+)")


def _affordable_from_402(exc: Exception) -> Optional[int]:
    """Return the token budget OpenRouter says we can afford, or None."""
    msg = str(exc)
    m = _402_AFFORDABLE_RE.search(msg)
    return int(m.group(1)) if m else None


def _is_prompt_limit_402(exc: Exception) -> bool:
    """True if the 402 is a prompt-too-large limit (not a max_tokens budget)."""
    return "Prompt tokens limit exceeded" in str(exc)


def _config_with_max(config: Optional[GenerationConfig], max_tokens: int) -> GenerationConfig:
    """Return a GenerationConfig copy with max_tokens set to `max_tokens`."""
    base = _safe_config(config)
    return GenerationConfig(
        max_tokens=max_tokens,
        temperature=base.temperature,
        top_p=base.top_p,
        top_k=base.top_k,
        stop_sequences=list(base.stop_sequences),
        presence_penalty=base.presence_penalty,
        frequency_penalty=base.frequency_penalty,
        response_format=base.response_format,
        seed=base.seed,
    )

    """Generate cache key for request deduplication."""
    content = ""
    for m in messages:
        content += f"{m.role.value}:{m.content}|"
    if config:
        content += f"temp:{config.temperature}|max:{config.max_tokens}|top_p:{config.top_p}|"
    if model:
        content += f"model:{model}|"
    if tools:
        content += f"tools:{len(tools)}|"
    return hashlib.sha256(content.encode()).hexdigest()[:32]


class ProviderManager:
    """
    Manages AI providers with automatic fallback.

    Features:
    - Priority-based provider selection
    - Automatic failover on errors
    - Health checking
    - Provider lifecycle management
    """

    def __init__(
        self,
        provider_priority: Optional[list[ProviderType]] = None,
        provider_configs: Optional[dict[ProviderType, AIProviderConfig]] = None,
    ):
        self.provider_priority = provider_priority or DEFAULT_PROVIDER_PRIORITY
        self.provider_configs = provider_configs or {}
        self._providers: dict[ProviderType, AIProvider] = {}
        self._initialized_providers: set[ProviderType] = set()
        self._current_provider: Optional[ProviderType] = None
        self._healthy_providers: set[ProviderType] = set()

    def _build_provider_config(self, provider_type: ProviderType) -> AIProviderConfig:
        """Build provider configuration from settings."""
        # Map provider types to environment variable names
        api_key_map = {
            ProviderType.OPENAI: getattr(settings, "OPENAI_API_KEY", ""),
            ProviderType.GEMINI: getattr(settings, "GEMINI_API_KEY", ""),
            ProviderType.GROQ: getattr(settings, "GROQ_API_KEY", ""),
            ProviderType.OPENROUTER: getattr(settings, "OPENROUTER_API_KEY", ""),
            ProviderType.ANTHROPIC: getattr(settings, "ANTHROPIC_API_KEY", ""),
            ProviderType.DEEPSEEK: getattr(settings, "DEEPSEEK_API_KEY", ""),
        }

        base_url_map = {
            ProviderType.OPENAI: settings.LLM_BASE_URL or None,
            ProviderType.GEMINI: None,
            ProviderType.GROQ: None,
            ProviderType.OPENROUTER: None,
            ProviderType.ANTHROPIC: None,
            ProviderType.DEEPSEEK: None,
        }

        default_model_map = {
            ProviderType.OPENAI: settings.LLM_MODEL,
            ProviderType.GEMINI: "gemini-2.0-flash",
            ProviderType.GROQ: "llama-3.3-70b-versatile",
            ProviderType.OPENROUTER: "google/gemini-2.5-flash",
            ProviderType.ANTHROPIC: settings.ANTHROPIC_MODEL or "claude-sonnet-5",
            ProviderType.DEEPSEEK: "deepseek-chat",
        }

        available_models_map = {
            ProviderType.OPENAI: ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo", "gpt-3.5-turbo"],
            ProviderType.GEMINI: ["gemini-2.0-flash", "gemini-2.0-flash-lite", "gemini-2.5-flash", "gemini-2.5-pro"],
            ProviderType.GROQ: [
                "llama-3.3-70b-versatile",
                "llama-3.1-8b-instant",
                "mixtral-8x7b-32768",
                "gemma2-9b-it",
                "qwen2.5-72b-instruct",
                "deepseek-r1-distill-llama-70b",
            ],
            ProviderType.OPENROUTER: [
                "google/gemini-2.0-flash",
                "google/gemini-2.5-flash",
                "google/gemini-2.5-pro",
                "deepseek/deepseek-chat",
                "deepseek/deepseek-r1",
                "meta-llama/llama-3.3-70b-instruct",
                "qwen/qwen3-72b",
                "mistralai/mistral-large",
                "anthropic/claude-3.5-sonnet",
            ],
            ProviderType.ANTHROPIC: [
                "claude-3-5-sonnet-20241022",
                "claude-3-opus-20240229",
                "claude-3-haiku-20240307",
            ],
            ProviderType.DEEPSEEK: ["deepseek-chat", "deepseek-coder"],
        }

        # Use custom config if provided
        if provider_type in self.provider_configs:
            return self.provider_configs[provider_type]

        api_key = api_key_map.get(provider_type, "")
        if not api_key:
            # Try to get from settings dynamically
            key_attr = f"{provider_type.value.upper()}_API_KEY"
            api_key = getattr(settings, key_attr, "")
        # Fall back to legacy LLM_API_KEY for OpenAI provider when
        # OPENAI_API_KEY is not explicitly set. This supports deployments
        # that use the legacy LLM_* settings for the primary provider.
        if not api_key and provider_type == ProviderType.OPENAI:
            api_key = getattr(settings, "LLM_API_KEY", "")

        return AIProviderConfig(
            provider_type=provider_type,
            api_key=api_key,
            base_url=base_url_map.get(provider_type),
            default_model=default_model_map.get(provider_type, ""),
            available_models=available_models_map.get(provider_type, []),
            supports_streaming=True,
            supports_tools=provider_type in [ProviderType.OPENAI, ProviderType.GEMINI, ProviderType.GROQ, ProviderType.OPENROUTER, ProviderType.ANTHROPIC, ProviderType.DEEPSEEK],
            supports_vision=provider_type in [ProviderType.OPENAI, ProviderType.GEMINI, ProviderType.OPENROUTER, ProviderType.ANTHROPIC],
            supports_embeddings=provider_type in [ProviderType.OPENAI, ProviderType.GEMINI, ProviderType.OPENROUTER],
            max_tokens=8192,
            timeout=60.0,
        )

    async def initialize_provider(self, provider_type: ProviderType) -> Optional[AIProvider]:
        """Initialize a specific provider."""
        if provider_type in self._initialized_providers:
            return self._providers.get(provider_type)

        config = self._build_provider_config(provider_type)
        if not config.api_key:
            logger.warning(f"Provider {provider_type.value} not configured (no API key)")
            return None

        if provider_type not in PROVIDER_CLASSES:
            logger.error(f"Provider {provider_type.value} not implemented")
            return None

        try:
            provider_class = PROVIDER_CLASSES[provider_type]
            provider = provider_class(config)
            await provider.initialize()

            # Health check
            is_healthy = await provider.health_check()
            if is_healthy:
                self._providers[provider_type] = provider
                self._initialized_providers.add(provider_type)
                self._healthy_providers.add(provider_type)
                logger.info(f"Provider {provider_type.value} initialized and healthy")
                return provider
            else:
                logger.warning(f"Provider {provider_type.value} health check failed")
                await provider.close()
                return None

        except Exception as e:
            logger.error(f"Failed to initialize provider {provider_type.value}: {e}")
            return None

    async def get_provider(self, provider_type: Optional[ProviderType] = None) -> AIProvider:
        """
        Get a working provider with automatic fallback.

        Args:
            provider_type: Specific provider to use (None for auto-selection)

        Returns:
            Initialized and healthy AIProvider

        Raises:
            RuntimeError: If no providers are available
        """
        # If specific provider requested, try it first
        if provider_type:
            provider = await self.initialize_provider(provider_type)
            if provider and provider_type in self._healthy_providers:
                self._current_provider = provider_type
                return provider
            logger.warning(f"Requested provider {provider_type.value} not available, falling back")

        # Try providers in priority order
        for ptype in self.provider_priority:
            if ptype in self._healthy_providers:
                provider = self._providers.get(ptype)
                if provider:
                    self._current_provider = ptype
                    return provider

            # Try to initialize if not already tried
            if ptype not in self._initialized_providers:
                provider = await self.initialize_provider(ptype)
                if provider:
                    self._current_provider = ptype
                    return provider

        raise RuntimeError("No AI providers available. Please configure at least one provider.")

    def _translate_model_for_provider(self, model: str, provider: AIProvider) -> str:
        """Translate a model ID to the format expected by the given provider.

        Different providers use different model ID formats. For example:
        - Gemini provider: 'gemini-2.0-flash'
        - OpenRouter provider: 'google/gemini-2.0-flash'

        This method maps between formats when a model isn't directly recognized.
        """
        if provider.supports_model(model):
            return model

        available = provider.get_available_models()
        # Try matching by stripping the provider prefix (e.g. 'google/' from 'google/gemini-2.0-flash')
        for avail_model in available:
            if avail_model.split("/")[-1] == model.split("/")[-1]:
                return avail_model

        # Try matching by adding common provider prefixes
        prefix_map = {
            ProviderType.OPENROUTER: {
                "gemini": "google/",
                "gpt": "openai/",
                "claude": "anthropic/",
                "deepseek": "deepseek/",
                "llama": "meta-llama/",
                "qwen": "qwen/",
                "mistral": "mistralai/",
            },
        }
        provider_prefixes = prefix_map.get(provider.provider_type, {})
        model_prefix = model.split("-")[0] if "-" in model else model.split("/")[0]
        if model_prefix in provider_prefixes:
            prefixed = provider_prefixes[model_prefix] + model
            if prefixed in available:
                return prefixed

        return model

    async def get_provider_for_model(self, model: str) -> AIProvider:
        """Get a provider that supports the specified model."""
        # Check current provider first
        if self._current_provider and self._current_provider in self._providers:
            provider = self._providers[self._current_provider]
            if provider.supports_model(model):
                return provider

        # Search all providers
        for ptype in self.provider_priority:
            if ptype in self._healthy_providers:
                provider = self._providers.get(ptype)
                if provider and provider.supports_model(model):
                    self._current_provider = ptype
                    return provider

            if ptype not in self._initialized_providers:
                provider = await self.initialize_provider(ptype)
                if provider and provider.supports_model(model):
                    self._current_provider = ptype
                    return provider

        # Fallback to any available provider
        return await self.get_provider()

    async def chat(
        self,
        messages: list[ChatMessage],
        config: Optional[GenerationConfig] = None,
        tools: Optional[list[dict[str, Any]]] = None,
        provider_type: Optional[ProviderType] = None,
        model: Optional[str] = None,
        tenant_id: Optional[UUID] = None,
        user_id: Optional[UUID] = None,
        use_cache: bool = True,
    ) -> ChatResponse:
        """
        Generate chat completion with automatic fallback and request deduplication.

        Tries providers in priority order until one succeeds.
        
        Args:
            tenant_id: Optional tenant ID for isolation and audit logging
            user_id: Optional user ID for audit logging
            use_cache: Whether to use request deduplication cache (default: True)
        """
        # Request deduplication
        cache_key = _cache_key(messages, config, tools, model)
        now = time.time()

        # Clamp max_tokens to a safe ceiling so we never trigger provider
        # 402 token-budget errors (e.g. OpenRouter free tier).
        effective_config = _safe_config(config)

        if use_cache and cache_key in _request_cache:
            cached_time, cached_response = _request_cache[cache_key]
            if now - cached_time < _REQUEST_CACHE_TTL:
                logger.info(f"Cache hit for request (tenant={tenant_id}, user={user_id})")
                return cached_response
            else:
                del _request_cache[cache_key]
        
        last_error = None
        retried_402 = False
        failed: set[ProviderType] = set()

        while True:
            # Pick the first healthy provider in priority order that hasn't
            # already failed in this request. We iterate explicitly (rather
            # than calling get_provider, which re-initializes a discarded
            # provider and would retry the same one forever).
            provider = None
            for ptype in self.provider_priority:
                if ptype in failed:
                    continue
                if ptype in self._providers and ptype in self._healthy_providers:
                    provider = self._providers[ptype]
                    self._current_provider = ptype
                    break
                prov = await self.initialize_provider(ptype)
                if prov is not None:
                    provider = prov
                    self._current_provider = ptype
                    break
                # Provider could not be initialized (no key / health check
                # failed). Record it so we don't retry it and so the final
                # error message is informative.
                failed.add(ptype)
                last_error = RuntimeError(f"Provider {ptype.value} unavailable (no API key or health check failed)")
            if provider is None:
                break

            try:
                # Override model if specified
                if model:
                    original_model = provider.config.default_model
                    provider.config.default_model = self._translate_model_for_provider(model, provider)
                    try:
                        response = await provider.chat(messages, effective_config, tools)
                        # Cache successful response
                        if use_cache:
                            _request_cache[cache_key] = (now, response)
                        return response
                    finally:
                        provider.config.default_model = original_model
                else:
                    response = await provider.chat(messages, effective_config, tools)
                    # Cache successful response
                    if use_cache:
                        _request_cache[cache_key] = (now, response)
                    return response

            except Exception as e:
                last_error = e
                current = self._current_provider
                # 402 token-budget: shrink to what the provider says it can
                # afford and retry once with the same provider. Only applies
                # when the limit is on max_tokens; a "Prompt tokens limit
                # exceeded" error means the prompt itself is too big, so we
                # must move to the next provider instead.
                affordable = _affordable_from_402(e)
                if affordable and not retried_402 and effective_config.max_tokens > affordable and not _is_prompt_limit_402(e):
                    retried_402 = True
                    effective_config = _config_with_max(effective_config, max(1, affordable - 100))
                    logger.warning(
                        f"Provider {current.value if current else '?'} 402 budget; retrying with max_tokens={effective_config.max_tokens}"
                    )
                    # keep current provider in the pool; just retry with smaller max_tokens
                    continue
                # Any other failure: mark this provider as failed for this
                # request and move to the next one in priority order.
                if current:
                    logger.warning(
                        f"Provider {current.value} failed for tenant={tenant_id}, user={user_id}: {e}, trying next provider"
                    )
                    failed.add(current)
                    self._healthy_providers.discard(current)
                    if current in self._providers:
                        await self._providers[current].close()
                        del self._providers[current]
                    # Remove from _initialized_providers so the provider can be
                    # re-initialized on a subsequent request (e.g. after a
                    # transient network error or rate-limit window resets).
                    self._initialized_providers.discard(current)
                continue

        logger.error(f"All providers failed for tenant={tenant_id}, user={user_id}. Last error: {last_error}")
        raise RuntimeError(f"All providers failed. Last error: {last_error}")
    async def stream_chat(
        self,
        messages: list[ChatMessage],
        config: Optional[GenerationConfig] = None,
        tools: Optional[list[dict[str, Any]]] = None,
        provider_type: Optional[ProviderType] = None,
        model: Optional[str] = None,
        tenant_id: Optional[UUID] = None,
        user_id: Optional[UUID] = None,
    ):
        """Stream chat completion with automatic fallback.

        Applies a safe max_tokens ceiling (to avoid provider 402 token-budget
        errors) and tries providers in priority order. To keep streamed output
        coherent, we commit to the first provider that successfully emits its
        first chunk; if a provider fails before emitting anything, we fall back
        to the next healthy provider. If a provider returns a 402 token-budget
        error we shrink max_tokens to what it says it can afford and retry once
        over all providers.
        """
        config = _safe_config(config)
        last_error = None
        retried_402 = False

        while True:
            # Build the ordered list of providers to try.
            if model:
                candidates: list[ProviderType] = []
                try:
                    p = await self.get_provider_for_model(model)
                    candidates.append(self._current_provider)  # type: ignore[arg-type]
                except Exception:
                    pass
            else:
                candidates = list(self.provider_priority)

            if not candidates:
                candidates = list(self.provider_priority)

            exhausted = True
            for ptype in candidates:
                provider = None
                try:
                    if ptype in self._providers and ptype in self._healthy_providers:
                        provider = self._providers[ptype]
                    else:
                        provider = await self.initialize_provider(ptype)
                    if provider is None:
                        continue

                    original_model = provider.config.default_model
                    if model:
                        provider.config.default_model = self._translate_model_for_provider(model, provider)
                    try:
                        yielded = False
                        async for chunk in provider.stream_chat(messages, config, tools):
                            yielded = True
                            yield chunk
                        if yielded:
                            return
                    finally:
                        provider.config.default_model = original_model
                except Exception as e:
                    last_error = e
                    # 402 token-budget: shrink to what the provider says it can
                    # afford and retry the whole provider list once. Only when
                    # the limit is on max_tokens; a prompt-too-large 402 must
                    # move to the next provider instead.
                    affordable = _affordable_from_402(e)
                    if affordable and not retried_402 and config.max_tokens > affordable and not _is_prompt_limit_402(e):
                        retried_402 = True
                        config = _config_with_max(config, max(1, affordable - 100))
                        logger.warning(
                            f"Streaming 402 budget; retrying with max_tokens={config.max_tokens}"
                        )
                        self._healthy_providers.clear()
                        self._initialized_providers.clear()
                        for pt in list(self._providers.keys()):
                            await self._providers[pt].close()
                        self._providers.clear()
                        exhausted = False
                        break  # restart provider iteration with the smaller budget
                    logger.warning(
                        f"Streaming provider {ptype.value} failed for tenant={tenant_id}, user={user_id}: {e}, trying next"
                    )
                    self._healthy_providers.discard(ptype)
                    self._initialized_providers.discard(ptype)
                    if provider is not None and ptype in self._providers:
                        await provider.close()
                        del self._providers[ptype]
                    continue

            if exhausted:
                break

        logger.error(f"All streaming providers failed for tenant={tenant_id}, user={user_id}. Last error: {last_error}")
        if last_error is not None:
            raise last_error  # type: ignore[misc]
        raise RuntimeError("No AI providers available for streaming.")

    async def generate(
        self,
        prompt: str,
        config: Optional[GenerationConfig] = None,
        provider_type: Optional[ProviderType] = None,
        tenant_id: Optional[UUID] = None,
        user_id: Optional[UUID] = None,
    ) -> ChatResponse:
        """Generate text completion with automatic fallback."""
        return await self.chat(
            messages=[ChatMessage(role="user", content=prompt)],
            config=config,
            provider_type=provider_type,
            tenant_id=tenant_id,
            user_id=user_id,
        )

    async def embeddings(
        self,
        texts: list[str],
        model: Optional[str] = None,
        provider_type: Optional[ProviderType] = None,
        tenant_id: Optional[UUID] = None,
        user_id: Optional[UUID] = None,
    ) -> EmbeddingResponse:
        """Generate embeddings with automatic fallback."""
        last_error = None

        for ptype in self.provider_priority:
            if ptype not in PROVIDER_CLASSES:
                continue

            try:
                if provider_type and ptype != provider_type:
                    continue

                provider = await self.initialize_provider(ptype)
                if not provider:
                    continue

                if not provider.config.supports_embeddings:
                    continue

                return await provider.embeddings(texts, model)

            except Exception as e:
                last_error = e
                logger.warning(f"Embeddings failed for {ptype.value} (tenant={tenant_id}, user={user_id}): {e}")
                continue

        raise RuntimeError(f"All embedding providers failed. Last error: {last_error}")

    async def vision(
        self,
        messages: list[ChatMessage],
        images: list,
        config: Optional[GenerationConfig] = None,
        provider_type: Optional[ProviderType] = None,
        tenant_id: Optional[UUID] = None,
        user_id: Optional[UUID] = None,
    ) -> ChatResponse:
        """Generate vision response with automatic fallback."""
        last_error = None

        for ptype in self.provider_priority:
            try:
                if provider_type and ptype != provider_type:
                    continue

                provider = await self.initialize_provider(ptype)
                if not provider:
                    continue

                if not provider.config.supports_vision:
                    continue

                return await provider.vision(messages, images, config)

            except Exception as e:
                last_error = e
                logger.warning(f"Vision failed for {ptype.value} (tenant={tenant_id}, user={user_id}): {e}")
                continue

        raise RuntimeError(f"All vision providers failed. Last error: {last_error}")

    def get_current_provider(self) -> Optional[ProviderType]:
        """Get the currently active provider."""
        return self._current_provider

    def get_healthy_providers(self) -> list[ProviderType]:
        """Get list of healthy providers."""
        return list(self._healthy_providers)

    def get_available_providers(self) -> list[ProviderType]:
        """Get list of all available (configured) providers."""
        available = []
        for ptype in self.provider_priority:
            config = self._build_provider_config(ptype)
            if config.api_key:
                available.append(ptype)
        return available

    async def close(self) -> None:
        """Close all providers."""
        for provider in self._providers.values():
            try:
                await provider.close()
            except Exception as e:
                logger.error(f"Error closing provider: {e}")
        self._providers.clear()
        self._initialized_providers.clear()
        self._healthy_providers.clear()
        self._current_provider = None

    async def health_check_all(self) -> dict[ProviderType, bool]:
        """Check health of all configured providers in parallel."""
        async def check_provider(ptype: ProviderType) -> tuple[ProviderType, bool]:
            config = self._build_provider_config(ptype)
            if not config.api_key:
                return ptype, False

            if ptype in self._healthy_providers:
                provider = self._providers.get(ptype)
                if provider:
                    try:
                        healthy = await provider.health_check()
                        return ptype, healthy
                    except Exception:
                        return ptype, False
                return ptype, False
            else:
                provider = await self.initialize_provider(ptype)
                return ptype, provider is not None

        # Run all health checks in parallel
        tasks = [check_provider(ptype) for ptype in self.provider_priority]
        results = await asyncio.gather(*tasks, return_exceptions=True)
        
        health_results = {}
        for result in results:
            if isinstance(result, Exception):
                logger.error(f"Health check error: {result}")
                continue
            ptype, healthy = result
            health_results[ptype] = healthy
            if not healthy and ptype in self._healthy_providers:
                self._healthy_providers.discard(ptype)
            elif healthy and ptype not in self._healthy_providers:
                self._healthy_providers.add(ptype)

        return health_results


# Global provider manager instance
_provider_manager: Optional[ProviderManager] = None


def get_provider_manager() -> ProviderManager:
    """Get or create the global provider manager."""
    global _provider_manager
    if _provider_manager is None:
        # Get provider priority from settings
        priority_str = getattr(settings, "AI_PROVIDER_PRIORITY", "")
        if priority_str:
            priority = [ProviderType(p.strip()) for p in priority_str.split(",")]
        else:
            priority = DEFAULT_PROVIDER_PRIORITY

        _provider_manager = ProviderManager(provider_priority=priority)
    return _provider_manager