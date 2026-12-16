from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/invoiceautomation"
    llm_api_key: str = ""
    smtp_host: str = "localhost"
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    from_email: str = "noreply@example.com"
    upload_dir: str = "uploads"
    upload_max_mb: int = 25
    jwt_secret: str
    jwt_expiry_days: int = 7

    model_config = {"env_prefix": "APP_"}


settings = Settings()
