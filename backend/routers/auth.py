from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session
from .. import database, models
from .. import state as app_state

router = APIRouter(prefix="/api", tags=["auth"])


class LoginRequest(BaseModel):
    username: str
    password: str


@router.post("/login")
def login(req: LoginRequest, db: Session = Depends(database.get_db)):
    user = db.query(models.User).filter_by(username=req.username).first()
    if not user or user.hashed_password != app_state.hash_password(req.password):
        raise HTTPException(status_code=401, detail="Identifiants incorrects")
    return {"token": app_state.create_token(user.username), "username": user.username}