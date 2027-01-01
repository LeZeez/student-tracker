from pydantic_ai import Agent, DeferredToolRequests
from pydantic_ai.capabilities import WebSearch
from pydantic_ai.exceptions import AgentRunError, ModelAPIError, ModelHTTPError
from pydantic_ai.models.anthropic import AnthropicModel
from pydantic_ai.models.google import GoogleModel
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.anthropic import AnthropicProvider
from pydantic_ai.providers.google import GoogleProvider
from pydantic_ai.providers.openai import OpenAIProvider

from internal.db_manager import ROOT

DEFAULT_PROMPT_PATH = ROOT / "PROMPT.md"
PROMPT_PATH = ROOT / "database" / "PROMPT.md"  # the edited one, not in git


def build_model(config):
    name, key = config["Model"], config["Key"]
    match config["Provider"]:
        case "anthropic":
            return AnthropicModel(name, provider=AnthropicProvider(api_key=key))
        case "google":
            return GoogleModel(name, provider=GoogleProvider(api_key=key))
        case "openai":
            return OpenAIChatModel(name, provider=OpenAIProvider(api_key=key))
        case "custom-openai":
            return OpenAIChatModel(
                name, provider=OpenAIProvider(api_key=key, base_url=config["BaseUrl"])
            )
        case other:
            raise ValueError(f"Unknown provider: {other}")


def explain_model_error(error: AgentRunError):
    if isinstance(error, ModelHTTPError):
        match error.status_code:
            case 401 | 403:
                return "The provider rejected the key. Check it in settings"
            case 404:
                return "The provider doesn't know this model. Check its name in settings"
            case 429:
                return "The provider says the limit is reached. Wait a bit and try again"
            case code if code >= 500:
                return "The provider is having problems. Try again in a moment"
            case code:
                return f"The provider refused the request ({code}). Check the model and key in settings"
    if isinstance(error, ModelAPIError):
        return "Could not reach the model. Check your connection, and the base URL in settings"
    return "The model gave a reply that can't be used. Try again"


def build_caps():
    ws = WebSearch(local="duckduckgo")
    return [ws]


def read_prompt():
    path = PROMPT_PATH if PROMPT_PATH.exists() else DEFAULT_PROMPT_PATH
    return path.read_text(encoding="utf-8")


def write_prompt(prompt: str):
    PROMPT_PATH.write_text(prompt, encoding="utf-8")


def reset_prompt():
    PROMPT_PATH.unlink(missing_ok=True)


def is_default_prompt():
    return not PROMPT_PATH.exists()


def build_instructions():
    return read_prompt().strip()


def build_agent(config, tools=()):
    return Agent(
        build_model(config), instructions=build_instructions(),
        capabilities=build_caps(), tools=tools,
        output_type=[str, DeferredToolRequests],
    )
