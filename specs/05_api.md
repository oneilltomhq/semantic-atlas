# Backend API Specification

## Overview

FastAPI server exposing conversation data, visualization points, and pipeline control. Runs locally on user's machine.

**Base URL**: `http://localhost:8000`

**Principles**:
- Local-only by default (bind to 127.0.0.1)
- No authentication required (single-user local app)
- JSON responses
- OpenAPI/Swagger docs at `/docs`

---

## Endpoints

### Health & Status

#### `GET /health`

Health check endpoint.

**Response** `200 OK`:
```json
{
  "status": "ok",
  "version": "0.1.0",
  "database": "connected"
}
```

#### `GET /stats`

Overall statistics for dashboard.

**Response** `200 OK`:
```json
{
  "conversations": {
    "total": 5155,
    "by_provider": {
      "chatgpt": 3606,
      "claude": 1549,
      "gemini": 0
    }
  },
  "date_range": {
    "earliest": "2023-03-15T19:50:22Z",
    "latest": "2024-12-01T14:30:00Z"
  },
  "pipeline": {
    "embedded": 5155,
    "clustered": 5155,
    "last_run": "2024-12-01T10:00:00Z"
  }
}
```

---

### Conversations

#### `GET /conversations`

List conversations with filtering and pagination.

**Query Parameters**:
| Param | Type | Description |
|-------|------|-------------|
| provider | string | Filter by provider (chatgpt, claude, gemini) |
| after | datetime | Conversations created after this date |
| before | datetime | Conversations created before this date |
| topic | int | Filter by topic ID at current level |
| level | string | Topic hierarchy level (default: "50") |
| q | string | Search query (title, future: content) |
| limit | int | Max results (default: 50, max: 500) |
| offset | int | Pagination offset |
| sort | string | Sort field (created_at, updated_at, title) |
| order | string | Sort order (asc, desc) |

**Response** `200 OK`:
```json
{
  "conversations": [
    {
      "id": "chatgpt:abc123",
      "provider": "chatgpt",
      "title": "Python debugging help",
      "model": "gpt-4",
      "created_at": "2024-01-15T10:30:00Z",
      "updated_at": "2024-01-15T11:45:00Z",
      "message_count": 12,
      "topic_id": 5,
      "topic_label": "Programming / Debugging"
    }
  ],
  "total": 1234,
  "limit": 50,
  "offset": 0
}
```

#### `GET /conversations/{id}`

Get full conversation with messages.

**Response** `200 OK`:
```json
{
  "id": "chatgpt:abc123",
  "provider": "chatgpt",
  "title": "Python debugging help",
  "model": "gpt-4",
  "created_at": "2024-01-15T10:30:00Z",
  "updated_at": "2024-01-15T11:45:00Z",
  "message_count": 12,
  "topic_id": 5,
  "topic_label": "Programming / Debugging",
  "messages": [
    {
      "index": 0,
      "role": "user",
      "content": "I'm getting a KeyError in my Python script...",
      "created_at": "2024-01-15T10:30:00Z"
    },
    {
      "index": 1,
      "role": "assistant", 
      "content": "Let me help you debug that...",
      "created_at": "2024-01-15T10:30:15Z",
      "model": "gpt-4"
    }
  ],
  "position": {
    "x": 3.45,
    "y": -2.18,
    "z": 1.02
  }
}
```

**Response** `404 Not Found`:
```json
{
  "error": "Conversation not found",
  "id": "chatgpt:abc123"
}
```

---

### Visualization Data

#### `GET /points`

Get all points for 3D visualization.

**Query Parameters**:
| Param | Type | Description |
|-------|------|-------------|
| level | string | Topic hierarchy level (default: "50") |
| provider | string | Filter by provider (optional) |
| after | datetime | Filter by date (optional) |
| before | datetime | Filter by date (optional) |
| topics | string | Comma-separated topic IDs to include |

**Response** `200 OK`:
```json
{
  "points": [
    {
      "id": "chatgpt:abc123",
      "x": 3.45,
      "y": -2.18,
      "z": 1.02,
      "topic_id": 5,
      "provider": "chatgpt",
      "title": "Python debugging help",
      "created_at": "2024-01-15T10:30:00Z"
    }
  ],
  "count": 5155,
  "bounds": {
    "x": [-10.5, 12.3],
    "y": [-8.2, 9.1],
    "z": [-6.4, 7.8]
  }
}
```

**Performance Note**: For large datasets, consider:
- Binary format (future: Arrow/msgpack)
- Streaming response
- Separate coords array from metadata

---

### Topics

#### `GET /topics`

Get topic list with labels and counts.

**Query Parameters**:
| Param | Type | Description |
|-------|------|-------------|
| level | string | Hierarchy level (default: "50") |

**Response** `200 OK`:
```json
{
  "level": "50",
  "available_levels": ["10", "25", "50", "leaf"],
  "topics": [
    {
      "id": 0,
      "label": "Programming / Python",
      "count": 342,
      "color": "#4285f4"
    },
    {
      "id": 1,
      "label": "Writing / Creative",
      "count": 256,
      "color": "#ea4335"
    },
    {
      "id": -1,
      "label": "Unclustered",
      "count": 89,
      "color": "#333333"
    }
  ],
  "total_topics": 48
}
```

---

### Pipeline Control

#### `POST /pipeline/import`

Start an import job.

**Request Body**:
```json
{
  "path": "/Users/alice/Downloads/chatgpt_export",
  "provider": "chatgpt"  // Optional, auto-detect if omitted
}
```

**Response** `202 Accepted`:
```json
{
  "job_id": "job-123",
  "status": "started",
  "message": "Import started for chatgpt"
}
```

#### `POST /pipeline/run`

Run full pipeline (embed, reduce, cluster, label).

**Request Body**:
```json
{
  "stages": ["embed", "reduce", "cluster", "label"],  // Optional, default all
  "force": false  // Recompute even if exists
}
```

**Response** `202 Accepted`:
```json
{
  "job_id": "job-456",
  "status": "started",
  "stages": ["embed", "reduce", "cluster", "label"]
}
```

#### `GET /pipeline/jobs/{job_id}`

Check job status.

**Response** `200 OK`:
```json
{
  "job_id": "job-456",
  "status": "running",  // pending, running, completed, failed
  "stage": "embed",
  "progress": {
    "current": 2500,
    "total": 5155
  },
  "started_at": "2024-01-15T10:00:00Z",
  "completed_at": null,
  "error": null
}
```

#### `GET /pipeline/runs`

List recent pipeline runs.

**Response** `200 OK`:
```json
{
  "runs": [
    {
      "id": 5,
      "stage": "cluster",
      "status": "completed",
      "started_at": "2024-01-15T10:00:00Z",
      "completed_at": "2024-01-15T10:00:30Z",
      "config": {
        "min_cluster_size": 10,
        "levels": ["10", "25", "50", "leaf"]
      }
    }
  ]
}
```

---

### Data Management

#### `DELETE /data`

Delete all data (conversations, embeddings, clusters).

**Response** `200 OK`:
```json
{
  "deleted": {
    "conversations": 5155,
    "messages": 45000,
    "embeddings": 5155,
    "topics": 48
  }
}
```

#### `DELETE /data/provider/{provider}`

Delete data for specific provider.

**Response** `200 OK`:
```json
{
  "deleted": {
    "conversations": 3606,
    "messages": 32000
  },
  "provider": "chatgpt"
}
```

---

## Pydantic Schemas

```python
from pydantic import BaseModel
from datetime import datetime
from typing import Optional

class ConversationSummary(BaseModel):
    id: str
    provider: str
    title: Optional[str]
    model: Optional[str]
    created_at: Optional[datetime]
    updated_at: Optional[datetime]
    message_count: int
    topic_id: int
    topic_label: str

class Message(BaseModel):
    index: int
    role: str
    content: str
    created_at: Optional[datetime]
    model: Optional[str]

class Position(BaseModel):
    x: float
    y: float
    z: float

class ConversationDetail(ConversationSummary):
    messages: list[Message]
    position: Position

class Point(BaseModel):
    id: str
    x: float
    y: float
    z: float
    topic_id: int
    provider: str
    title: Optional[str]
    created_at: Optional[datetime]

class Topic(BaseModel):
    id: int
    label: str
    count: int
    color: str

class JobStatus(BaseModel):
    job_id: str
    status: str  # pending, running, completed, failed
    stage: Optional[str]
    progress: Optional[dict]
    started_at: datetime
    completed_at: Optional[datetime]
    error: Optional[str]
```

---

## Error Responses

All errors follow consistent format:

```json
{
  "error": "Error description",
  "detail": "Additional context",
  "code": "ERROR_CODE"
}
```

| Status | Code | Description |
|--------|------|-------------|
| 400 | INVALID_REQUEST | Bad request parameters |
| 404 | NOT_FOUND | Resource not found |
| 409 | CONFLICT | Pipeline already running |
| 500 | INTERNAL_ERROR | Server error |

---

## CORS Configuration

For local development with Vite frontend:

```python
from fastapi.middleware.cors import CORSMiddleware

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],  # Vite dev server
    allow_methods=["*"],
    allow_headers=["*"],
)
```

---

## Legacy Reference

Current frontend (`legacy/three-app/src/main.js`) expects:
- `/data/umap_3d.jsonl` → Replace with `/points`
- `/data/topic_levels.json` → Replace with `/topics`
- `/data/topic_labels.json` → Replace with `/topics`
- `/data/cards_v2.jsonl` → Replace with `/conversations/{id}`

Migration path: Frontend fetches from API instead of static files.
