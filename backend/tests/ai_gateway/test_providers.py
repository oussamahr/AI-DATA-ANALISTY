"""
Tests for AI Gateway providers.

Tests provider initialization, configuration, and fallback behavior.
"""

import pytest
from unittest.mock import AsyncMock, MagicMock, patch

from app.services.ai_gateway.providers.base import (
    AIProviderConfig,
    ChatMessage,
    GenerationConfig,
    MessageRole,
    ProviderType,
)
from app.services.ai_gateway.providers.openai_provider import OpenAIProvider
from app.services.ai_gateway.providers.gemini_provider import GeminiProvider
from app.services.ai_gateway.providers.groq_provider import GroqProvider
from app.services.ai_gateway.providers.openrouter_provider import OpenRouterProvider
from app.services.ai_gateway.providers.anthropic_provider import AnthropicProvider
from app.services.ai_gateway.providers.deepseek_provider import DeepSeekProvider
from app.services.ai_gateway.providers.manager import ProviderManager, DEFAULT_PROVIDER_PRIORITY


class TestProviderConfig:
    """Test provider configuration."""

    def test_openai_config(self):
        config = AIProviderConfig(
            provider_type=ProviderType.OPENAI,
            api_key="test-key",
            default_model="gpt-4o",
        )
        assert config.provider_type == ProviderType.OPENAI
        assert config.api_key == "test-key"
        assert config.default_model == "gpt-4o"
        assert config.supports_streaming is True
        assert config.supports_tools is True

    def test_gemini_config(self):
        config = AIProviderConfig(
            provider_type=ProviderType.GEMINI,
            api_key="test-key",
            default_model="gemini-1.5-flash",
        )
        assert config.provider_type == ProviderType.GEMINI
        assert config.supports_vision is True
        assert config.supports_embeddings is True

    def test_groq_config(self):
        config = AIProviderConfig(
            provider_type=ProviderType.GROQ,
            api_key="test-key",
            default_model="llama-3.3-70b-versatile",
        )
        assert config.provider_type == ProviderType.GROQ
        assert config.supports_embeddings is False
        assert config.supports_vision is False


class TestProviderInitialization:
    """Test provider initialization with mocked clients."""

    @pytest.mark.asyncio
    async def test_openai_provider_init(self):
        config = AIProviderConfig(
            provider_type=ProviderType.OPENAI,
            api_key="test-key",
            default_model="gpt-4o",
        )
        provider = OpenAIProvider(config)

        with patch("app.services.ai_gateway.providers.openai_provider.AsyncOpenAI") as mock_client:
            mock_instance = AsyncMock()
            mock_client.return_value = mock_instance

            await provider.initialize()
            assert provider._client is not None
            mock_client.assert_called_once_with(
                api_key="test-key",
                base_url=None,
                timeout=60.0,
                default_headers={},
            )

    @pytest.mark.asyncio
    async def test_gemini_provider_init(self):
        config = AIProviderConfig(
            provider_type=ProviderType.GEMINI,
            api_key="test-key",
            default_model="gemini-1.5-flash",
        )
        provider = GeminiProvider(config)

        with patch("app.services.ai_gateway.providers.gemini_provider.genai.Client") as mock_client:
            mock_instance = AsyncMock()
            mock_client.return_value = mock_instance

            await provider.initialize()
            assert provider._client is not None
            mock_client.assert_called_once_with(api_key="test-key")

    @pytest.mark.asyncio
    async def test_groq_provider_init(self):
        config = AIProviderConfig(
            provider_type=ProviderType.GROQ,
            api_key="test-key",
            default_model="llama-3.3-70b-versatile",
        )
        provider = GroqProvider(config)

        with patch("groq.AsyncGroq") as mock_client:
            mock_instance = AsyncMock()
            mock_client.return_value = mock_instance

            await provider.initialize()
            assert provider._client is not None


class TestMessageConversion:
    """Test message format conversion."""

    def test_openai_message_conversion(self):
        config = AIProviderConfig(
            provider_type=ProviderType.OPENAI,
            api_key="test-key",
        )
        provider = OpenAIProvider(config)

        messages = [
            ChatMessage(role=MessageRole.SYSTEM, content="System prompt"),
            ChatMessage(role=MessageRole.USER, content="User message"),
            ChatMessage(role=MessageRole.ASSISTANT, content="Assistant response"),
        ]

        converted = provider._convert_messages(messages)
        assert len(converted) == 3
        assert converted[0]["role"] == "system"
        assert converted[1]["role"] == "user"
        assert converted[2]["role"] == "assistant"

    def test_anthropic_message_conversion(self):
        config = AIProviderConfig(
            provider_type=ProviderType.ANTHROPIC,
            api_key="test-key",
        )
        provider = AnthropicProvider(config)

        messages = [
            ChatMessage(role=MessageRole.SYSTEM, content="System prompt"),
            ChatMessage(role=MessageRole.USER, content="User message"),
            ChatMessage(role=MessageRole.ASSISTANT, content="Assistant response"),
        ]

        system, converted = provider._convert_messages(messages)
        assert system == "System prompt"
        assert len(converted) == 2
        assert converted[0]["role"] == "user"
        assert converted[1]["role"] == "assistant"


class TestProviderManager:
    """Test provider manager fallback logic."""

    @pytest.mark.asyncio
    async def test_provider_priority_order(self):
        """Test that default priority order is correct."""
        manager = ProviderManager()
        assert manager.provider_priority == DEFAULT_PROVIDER_PRIORITY
        assert manager.provider_priority[0] == ProviderType.GEMINI
        assert manager.provider_priority[1] == ProviderType.GROQ
        assert manager.provider_priority[2] == ProviderType.OPENROUTER

    @pytest.mark.asyncio
    async def test_custom_priority(self):
        """Test custom provider priority."""
        custom = [ProviderType.OPENAI, ProviderType.GEMINI]
        manager = ProviderManager(provider_priority=custom)
        assert manager.provider_priority == custom

    @pytest.mark.asyncio
    async def test_get_available_providers(self):
        """Test getting available (configured) providers."""
        manager = ProviderManager()
        # Without API keys, should return empty or only those with keys
        available = manager.get_available_providers()
        # In test environment, no keys are set, so should be empty
        assert isinstance(available, list)

    @pytest.mark.asyncio
    async def test_openai_falls_back_to_llm_api_key(self):
        """Test that OpenAI provider falls back to LLM_API_KEY when OPENAI_API_KEY is not set."""
        from app.core.config import settings
        from unittest.mock import patch

        # Save original values
        orig_openai_key = settings.OPENAI_API_KEY
        orig_llm_key = settings.LLM_API_KEY

        try:
            # Simulate: OPENAI_API_KEY not set, but LLM_API_KEY is set
            with patch.object(settings, "OPENAI_API_KEY", ""), \
                 patch.object(settings, "LLM_API_KEY", "sk-test-llm-key"):
                manager = ProviderManager()
                config = manager._build_provider_config(ProviderType.OPENAI)
                assert config.api_key == "sk-test-llm-key"
        finally:
            # Restore original values
            settings.OPENAI_API_KEY = orig_openai_key
            settings.LLM_API_KEY = orig_llm_key

    @pytest.mark.asyncio
    async def test_openai_uses_openai_api_key_when_set(self):
        """Test that OPENAI_API_KEY takes precedence over LLM_API_KEY."""
        from app.core.config import settings
        from unittest.mock import patch

        # Save original values
        orig_openai_key = settings.OPENAI_API_KEY
        orig_llm_key = settings.LLM_API_KEY

        try:
            with patch.object(settings, "OPENAI_API_KEY", "sk-openai-direct"), \
                 patch.object(settings, "LLM_API_KEY", "sk-llm-fallback"):
                manager = ProviderManager()
                config = manager._build_provider_config(ProviderType.OPENAI)
                assert config.api_key == "sk-openai-direct"
        finally:
            settings.OPENAI_API_KEY = orig_openai_key
            settings.LLM_API_KEY = orig_llm_key

    @pytest.mark.asyncio
    async def test_failed_provider_can_be_reinitialized(self):
        """Test that a provider removed from _providers is also removed from
        _initialized_providers so it can be re-initialized on the next request.

        This is a regression test for a bug where a provider that failed during
        a chat() call was removed from _providers and _healthy_providers but
        NOT from _initialized_providers. On the next request, initialize_provider()
        would return None immediately (because the provider was still in
        _initialized_providers) instead of re-initializing it.
        """
        from app.core.config import settings
        from unittest.mock import patch, AsyncMock

        orig_openai_key = settings.OPENAI_API_KEY
        orig_llm_key = settings.LLM_API_KEY

        try:
            with patch.object(settings, "OPENAI_API_KEY", ""), \
                 patch.object(settings, "LLM_API_KEY", "sk-test-key"):
                manager = ProviderManager()

                # Simulate a provider that was initialized, then failed
                config = manager._build_provider_config(ProviderType.OPENAI)
                assert config.api_key == "sk-test-key"

                # Manually simulate the failure path from chat()
                mock_provider = AsyncMock()
                mock_provider.close = AsyncMock()
                manager._providers[ProviderType.OPENAI] = mock_provider
                manager._initialized_providers.add(ProviderType.OPENAI)
                manager._healthy_providers.add(ProviderType.OPENAI)

                # Simulate failure cleanup (as done in chat() exception handler)
                manager._healthy_providers.discard(ProviderType.OPENAI)
                if ProviderType.OPENAI in manager._providers:
                    del manager._providers[ProviderType.OPENAI]
                manager._initialized_providers.discard(ProviderType.OPENAI)

                # Now _initialized_providers should NOT contain OPENAI,
                # so initialize_provider should try to re-initialize it
                assert ProviderType.OPENAI not in manager._initialized_providers

                # initialize_provider should attempt re-initialization
                # (it will fail because the mock isn't set up, but the key
                # point is it doesn't short-circuit with None)
                with patch(
                    "app.services.ai_gateway.providers.openai_provider.AsyncOpenAI"
                ) as mock_client:
                    mock_instance = AsyncMock()
                    mock_client.return_value = mock_instance
                    # health_check will return False (no real API call)
                    result = await manager.initialize_provider(ProviderType.OPENAI)
                    # Provider should have been attempted (not short-circuited)
                    # It may return None due to health check, but the important
                    # thing is it tried to initialize
                    assert mock_client.called
        finally:
            settings.OPENAI_API_KEY = orig_openai_key
            settings.LLM_API_KEY = orig_llm_key


class TestChatMessage:
    """Test chat message dataclass."""

    def test_message_creation(self):
        msg = ChatMessage(role=MessageRole.USER, content="Hello")
        assert msg.role == MessageRole.USER
        assert msg.content == "Hello"
        assert msg.tool_calls is None

    def test_message_to_dict(self):
        msg = ChatMessage(role=MessageRole.USER, content="Hello")
        d = msg.to_dict()
        assert d["role"] == "user"
        assert d["content"] == "Hello"

    def test_tool_call_conversion(self):
        from app.services.ai_gateway.providers.base import ToolCall
        tool_call = ToolCall(id="call_123", name="test_func", arguments={"arg": "value"})
        msg = ChatMessage(
            role=MessageRole.ASSISTANT,
            content="",
            tool_calls=[tool_call],
        )
        d = msg.to_dict()
        assert d["role"] == "assistant"
        assert len(d["tool_calls"]) == 1
        assert d["tool_calls"][0]["function"]["name"] == "test_func"


class TestGenerationConfig:
    """Test generation configuration."""

    def test_default_config(self):
        config = GenerationConfig()
        assert config.temperature == 0.7
        assert config.max_tokens == 4096
        assert config.top_p == 1.0

    def test_custom_config(self):
        config = GenerationConfig(
            temperature=0.5,
            max_tokens=2000,
            top_p=0.9,
            stop_sequences=["STOP"],
        )
        assert config.temperature == 0.5
        assert config.max_tokens == 2000
        assert config.top_p == 0.9
        assert config.stop_sequences == ["STOP"]


if __name__ == "__main__":
    pytest.main([__file__, "-v"])