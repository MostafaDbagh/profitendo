"""Read one tenant's document history in the order shown on its list screen."""
from fastapi import HTTPException

PAGE_SIZE = 25


async def document_page(collection, business_id, page, date_field, *, expense_total=False):
    if not 1 <= page <= 2_147_483_647:
        raise HTTPException(422, "Invalid page")
    scope = {"business_id": business_id}
    totals = {}
    if expense_total:
        groups = await collection.aggregate([
            {"$match": scope},
            {"$group": {"_id": None, "total": {"$sum": 1}, "amount": {"$sum": "$amount"}}},
        ]).to_list(1)
        total = groups[0]["total"] if groups else 0
        totals["amount"] = groups[0]["amount"] if groups else 0
    else:
        total = await collection.count_documents(scope)
    page = min(page, max(1, (total + PAGE_SIZE - 1) // PAGE_SIZE))
    items = await (collection.find(scope, {"_id": 0})
                   .sort([(date_field, -1), ("_id", -1)])
                   .skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).to_list(PAGE_SIZE))
    return {"page": page, "pageSize": PAGE_SIZE, "total": total, "items": items, **totals}
