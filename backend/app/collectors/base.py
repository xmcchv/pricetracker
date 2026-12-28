from abc import ABC, abstractmethod
from typing import Any


class CollectError(Exception):
    """采集失败异常，携带可读原因"""


class BaseCollector(ABC):
    source_type: str = "base"

    @abstractmethod
    async def fetch(self, item: dict[str, Any]) -> tuple[float, str, dict[str, Any]]:
        """返回 (价格, 备注/来源说明, 附加元数据)"""
        raise NotImplementedError
