# 跑前空品地圖 Pre-Run Air Map

臺北跑者的空氣品質地圖：把臺北 12 個空品測站 30 天（2026/09/17–10/16）的逐時資料，和公園、河濱、人行道、樹蔭、車流、捷運人流放在同一張地圖上，幫你挑空氣較好的時段與路線。

A map for runners in Taipei: 30 days of hourly air-quality data from 12 stations, together with parks, riversides, sidewalks, tree shade, traffic and MRT crowds, to help pick a cleaner hour and route.

- 純靜態網頁（MapLibre GL），資料都在 `data/`，不需要伺服器程式或金鑰。
- 資料來源、時間與限制：網站左側「資料來源與檢核」。
- 數值是 30 天同一小時的平均與距離推估，不是即時預報，也不是現場實測。

這個資料夾由 `publish.ps1` 從專題資料夾複製產生，請不要直接修改這裡的檔案。
