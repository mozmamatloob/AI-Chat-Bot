import io
import re
import asyncio
import httpx
from fastapi import FastAPI, HTTPException, UploadFile, File, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel
from PIL import Image
import PyPDF2
import google.genai as genai

import os
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

GEMINI_API_KEY   = os.getenv("GEMINI_API_KEY", "")
LEONARDO_API_KEY = os.getenv("LEONARDO_API_KEY", "")

LEONARDO_MODEL_ID = "de7d3faf-762f-48e0-b3b7-9d0ac3a3fcf3"  
LEONARDO_BASE_URL = "https://cloud.leonardo.ai/api/rest/v1"
LEONARDO_HEADERS  = {
    "accept":        "application/json",
    "content-type":  "application/json",
    "authorization": f"Bearer {LEONARDO_API_KEY}",
}

client     = genai.Client(api_key=GEMINI_API_KEY)
MODEL_NAME = "models/gemini-flash-latest"

app = FastAPI(title="Gemini + Leonardo AI Chatbot")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/static", StaticFiles(directory="static"), name="static")
templates = Jinja2Templates(directory="templates")


@app.get("/")
def root(request: Request):
    return templates.TemplateResponse("index.html", {"request": request})


@app.get("/config")
def get_config():
    return {
        "firebaseConfig": {
            "apiKey": os.getenv("FIREBASE_API_KEY", ""),
            "authDomain": os.getenv("FIREBASE_AUTH_DOMAIN", ""),
            "projectId": os.getenv("FIREBASE_PROJECT_ID", ""),
            "storageBucket": os.getenv("FIREBASE_STORAGE_BUCKET", ""),
            "messagingSenderId": os.getenv("FIREBASE_MESSAGING_SENDER_ID", ""),
            "appId": os.getenv("FIREBASE_APP_ID", "")
        }
    }


class ChatRequest(BaseModel):
    message: str


IMAGE_TRIGGERS = [
    r"\bgenerate\s+(an?\s+)?image\b",
    r"\bcreate\s+(an?\s+)?image\b",
    r"\bdraw\s+(an?\s+)?(me\s+)?(a\s+)?",
    r"\bshow\s+me\s+(an?\s+)?image\b",
    r"\bpaint\s+(an?\s+)?",
    r"\bgenerate\s+(an?\s+)?picture\b",
    r"\bmake\s+(an?\s+)?image\b",
    r"\bgenerate\s+(an?\s+)?photo\b",
    r"\bcreate\s+(an?\s+)?picture\b",
]

def detect_image_request(text: str):
    lower = text.lower()
    for pattern in IMAGE_TRIGGERS:
        match = re.search(pattern, lower)
        if match:
            prompt = text[match.end():].strip()
            return True, prompt or text
    return False, ""

async def generate_image_leonardo(prompt: str) -> str:
    async with httpx.AsyncClient(timeout=60.0) as http:

      
        payload = {
            "prompt":     prompt,
            "modelId":    LEONARDO_MODEL_ID,
            "width":      768,
            "height":     512,
            "num_images": 1,
            "public":     False,
        }
        start_resp = await http.post(
            f"{LEONARDO_BASE_URL}/generations",
            headers=LEONARDO_HEADERS,
            json=payload,
        )
        if start_resp.status_code != 200:
            raise HTTPException(502, detail=f"Leonardo start error: {start_resp.text}")

        generation_id = start_resp.json().get("sdGenerationJob", {}).get("generationId")
        if not generation_id:
            raise HTTPException(502, detail=f"No generationId: {start_resp.json()}")

       
        for _ in range(15):
            await asyncio.sleep(3)
            poll = await http.get(
                f"{LEONARDO_BASE_URL}/generations/{generation_id}",
                headers=LEONARDO_HEADERS,
            )
            if poll.status_code != 200:
                raise HTTPException(502, detail=f"Leonardo poll error: {poll.text}")

            info   = poll.json().get("generations_by_pk", {})
            status = info.get("status", "PENDING")

            if status == "COMPLETE":
                images = info.get("generated_images", [])
                if images:
                    return images[0]["url"]
                raise HTTPException(502, detail="COMPLETE but no images.")
            elif status == "FAILED":
                raise HTTPException(502, detail="Leonardo generation failed.")

        raise HTTPException(504, detail="Timed out after 45s.")


@app.post("/chat")
async def chat_endpoint(request: ChatRequest):
    text = request.message.strip()
    if not text:
        raise HTTPException(400, detail="Message cannot be empty!")

    is_img, img_prompt = detect_image_request(text)
    if is_img:
        try:
            image_url = await generate_image_leonardo(img_prompt)
            reply = f"__IMAGE_GENERATED__:{image_url}:__CAPTION__:Here's your generated image for: *{img_prompt}*"
            return {"status": "success", "reply": reply, "type": "image"}
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(500, detail=f"Image generation failed: {e}")

    try:
        result = client.models.generate_content(model=MODEL_NAME, contents=text)
        return {"status": "success", "reply": result.text, "type": "text"}
    except Exception as e:
        print(f"Gemini error: {e}")
        raise HTTPException(500, detail=str(e))

@app.post("/upload")
async def upload_file(file: UploadFile = File(...), message: str = ""):
    if not file:
        raise HTTPException(400, detail="No file provided!")

    content      = await file.read()
    content_type = file.content_type or ""
    filename     = file.filename or ""

    try:
      
        if content_type.startswith("image/"):
            image  = Image.open(io.BytesIO(content))
            prompt = message or "Describe this image in detail."
            result = client.models.generate_content(model=MODEL_NAME, contents=[prompt, image])

   
        elif content_type == "application/pdf" or filename.endswith(".pdf"):
            pdf_reader = PyPDF2.PdfReader(io.BytesIO(content))
            extracted  = "".join(p.extract_text() or "" for p in pdf_reader.pages)
            prompt     = f"{message}\n\nDocument content:\n{extracted}" if message else f"Summarize this PDF:\n{extracted}"
            result     = client.models.generate_content(model=MODEL_NAME, contents=prompt)

  
        elif filename.endswith(".docx") or content_type in (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ):
            try:
                import docx
                doc        = docx.Document(io.BytesIO(content))
                extracted  = "\n".join(p.text for p in doc.paragraphs)
            except ImportError:
                extracted = content.decode("utf-8", errors="ignore")
            prompt = f"{message}\n\nDocument content:\n{extracted}" if message else f"Summarize this document:\n{extracted}"
            result = client.models.generate_content(model=MODEL_NAME, contents=prompt)

     
        elif filename.endswith((".csv", ".xls", ".xlsx")):
            try:
                import pandas as pd
                if filename.endswith(".csv"):
                    df = pd.read_csv(io.BytesIO(content))
                else:
                    df = pd.read_excel(io.BytesIO(content))
                extracted = df.to_string(index=False)
            except Exception:
                extracted = content.decode("utf-8", errors="ignore")
            prompt = f"{message}\n\nSpreadsheet data:\n{extracted}" if message else f"Analyze this data:\n{extracted}"
            result = client.models.generate_content(model=MODEL_NAME, contents=prompt)

        else:
            extracted = content.decode("utf-8", errors="ignore")
            prompt    = f"{message}\n\nFile content:\n{extracted}" if message else f"Summarize:\n{extracted}"
            result    = client.models.generate_content(model=MODEL_NAME, contents=prompt)

        return {"status": "success", "reply": result.text, "type": "text"}

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(500, detail=f"Error processing file: {e}")
