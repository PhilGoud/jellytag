from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
import os

# L'URL est passée par Docker, ou on utilise une locale par défaut
DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://jellytag:jellypassword@localhost:5432/jellytag_db")

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    pool_recycle=1800,
    pool_size=10,
    max_overflow=20,
    connect_args={
        "keepalives": 1,
        "keepalives_idle": 30,
        "keepalives_interval": 10,
        "keepalives_count": 5,
    },
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()