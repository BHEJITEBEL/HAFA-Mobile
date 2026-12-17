#!/bin/sh
# Dijalankan oleh container Kubo pada SETIAP permulaan (sebelum daemon), melalui /container-init.d.
set -e
# Gateway hanya menyajikan kandungan yang disimpan pada nod ini — bukan sebarang CID dari
# rangkaian IPFS awam (elak API HAFA menjadi proksi terbuka untuk kandungan orang lain).
ipfs config --json Gateway.NoFetch true
echo "[hafa] Gateway.NoFetch = $(ipfs config Gateway.NoFetch)"
