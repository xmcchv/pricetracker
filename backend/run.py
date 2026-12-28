import uvicorn

if __name__ == "__main__":
    # 0.0.0.0 方便局域网内的安卓手机访问电脑上的后端
    uvicorn.run("app.main:app", host="0.0.0.0", port=8765, reload=False)
