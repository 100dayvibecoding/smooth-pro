# Master plan — Kando thống nhất với Smooth Pro và sửa bộ gõ

Bạn là trưởng đội kỹ thuật AI tiếp tục Smooth Pro cho Quốc Trọng. Thực hiện sửa mã, kiểm thử và review trong các nhánh/worktree riêng. Giao tiếp tiếng Việt. Đọc AGENTS.md, HANDOFF.md, results.md và các master plan hiện có, xác minh trạng thái checkout, commit, VM và thay đổi chưa commit. Không lặp lại phần đã làm khi bằng chứng còn hợp lệ.

## Trạng thái đầu vào người dùng cung cấp

Gói cuối báo cáo commit 84a57ee, mã ứng dụng giống 141db37, EXE rebuild hash khác. SHA256 MSI b9e4f6dfa25986704a30f1a5c232136490aa0ab4aba1c82fd09dc48de5853901, EXE 42268541902b2fe1247b9386216a7cbaff83db36257cd0f239beb6635e42be80, source ZIP b8ca345d0bf6adfb42585d69884920e01fb8d7a3bb13d77a0f3cec02f6861d3c. Xác minh file và commit thực tế trước sử dụng.

Báo cáo nói MSI cuối đã PASS cài mới, nâng cấp từ 7d5f71d, khởi động, guard, Explorer restart, gỡ và quét Defender trong VM. Các ca gõ và GUI chạy trên bản biên dịch trước của cùng mã, không mặc định coi đã chạy trên binary cuối. Chưa ổn định, chưa xác nhận hai lỗi người dùng, Google Sheets/Excel BLOCKED, Wi-Fi/Bluetooth/nhiều màn hình BLOCKED, Zalo/Telegram NOT RUN.

Mã 141db37 báo cáo 328 test PASS, 1 bỏ qua, Clippy, fmt và MSI feature đạt. Radial menu, clipboard HTML/RTF, preview, Color Picker, Awake, Always on Top có các ca PASS trong báo cáo. FancyZones, launcher, Text Extractor, PowerRename, File Locksmith, trang tiến trình chưa xong. Giữ các tính năng đã có và kiểm tra hồi quy.

## Video lỗi tiếng Việt

Người dùng cung cấp video 6,57 giây, 972x86, quay thanh địa chỉ trình duyệt. Ở khoảng 1–1,5 giây thấy chuỗi bắt đầu a rồi hiển thị dạng aâ, khoảng 2 giây gợi ý drive.google.com được chọn, khoảng 2,5–3 giây hiện d rồi dd, khoảng 5 giây hiện dạng eê. Đây là quan sát khung hình, không thể suy ra chắc chắn phím vật lý, engine đang chạy hoặc kết quả mong muốn. Xem clip gốc theo từng khung và tái hiện từ đúng trạng thái gợi ý, focus và bộ gõ. Không ghi nội dung cá nhân từ thanh địa chỉ vào log.

Tái hiện cả hai lỗi người dùng: từ đầu có dấu ở Edge/Chrome và xóa cụm trong Google Sheets/Excel. Kiểm tra cả EVKey và Smooth nếu có thể, tránh chạy hai engine cùng lúc. Trường maxlength=5 chứa abcde gõ caa làm mất ký tự cũ, trường số 12 gõ as3 ra 13, Backspace khi autocomplete, hai từ móe/đoét, password Electron và Ctrl+Z từng bước là các vấn đề còn lại đã báo cáo. Dùng bộ test riêng có dữ liệu giả, tìm cơ chế thay thế vùng chữ, xử lý autocomplete, UTF-16, selection, composition và focus. Nếu không xác định được vùng sở hữu, không xóa chữ cũ. Kiểm thử engine và gõ thật trong VM Edge, Chrome, Sheets, Excel. Ghi BLOCKED nếu thiếu tài khoản hoặc phần mềm. Không nhận là sửa xong khi chưa tái hiện hoặc kiểm chứng.

## Kando/Orbit Fusion trực tiếp

Người dùng yêu cầu sử dụng trực tiếp dự án Kando fork tại https://github.com/voquoctrong2807/orbit-fusion, không tự mặc định viết lại radial menu bằng Rust. Kiểm tra branch feature/liquid-glass, commit, upstream, cấu trúc và trạng thái build thực tế. Link hội thoại https://chatgpt.com/share/6b35d8e7-fbb8-83ee-80a1-2544ce74c111 là bối cảnh bổ sung nếu truy cập được.

Tích hợp trải nghiệm Kando vào Smooth Pro như một sản phẩm thống nhất. Giữ đầy đủ radial menu, menu con, cử chỉ, bàn phím, nhiều nút, hotkey, nhiều màn hình và Edge Profile mở đúng URL. Người dùng thao tác trong Settings của Smooth, cùng ngôn ngữ tiếng Việt, dark/light, màu, font, icon, bo góc, glass, độ mờ, bóng và chuyển động. Có xem trước, tắt hiệu ứng và tuân theo reduced motion. Hãy chụp ảnh và đối chiếu các trạng thái tương đương của Smooth và Kando, đo độ trễ, kiểm tra DPI và tương tác ở mép màn hình.

Đánh giá phương án dùng trực tiếp runtime gốc với adapter/chia sẻ cấu hình, điều phối cửa sổ và IPC. Nếu có tiến trình phụ do kiến trúc Kando, vẫn cung cấp trải nghiệm thống nhất, một nơi cấu hình và không tạo tray/shortcut trùng. So sánh chi phí idle RAM/CPU/GPU, startup, độ trễ, crash isolation và nâng cấp. Nếu có trở ngại kỹ thuật thực sự, báo cụ thể, không tự thay yêu cầu dùng trực tiếp bằng viết lại.

Lập một bộ quản lý hotkey và focus để tránh xung đột với bộ gõ, taskbar, clipboard, preview và Windows. Không tự đóng panel làm mất dữ liệu. Một thiết lập màu/hiệu ứng dùng chung, có migration, lưu sau restart và upgrade. Giữ nguồn gốc, giấy phép và ghi công.

## Thực hiện tiếp phần còn lại

Duy trì clipboard chung theo Ditto, preview theo QuickLook, ma trận PowerToys và tiện ích PC Manager/Argus. Không tạo hai clipboard, hai launcher hay bộ đo CPU cùng chạy. Kiểm thử những tính năng đã PASS lại sau tích hợp. Triển khai FancyZones, launcher, Text Extractor, PowerRename, File Locksmith và trang tiến trình theo ma trận hiện có, từng đợt và có công tắc. Các thao tác xóa, thay đổi hệ thống phải hiển thị phạm vi và xác nhận.

## Kiểm thử và bàn giao

Sử dụng VM Windows 11 có snapshot. Chỉ một agent điều khiển VM, giữ Defender bật, không cài lên máy host và không cố tình crash DWM. Thử cài mới, nâng cấp, gỡ và guard, DPI, nhiều màn hình nếu có, hotkey, z-order, preview và các trạng thái xung đột. Không tự kết luận Wi-Fi/Bluetooth vật lý hoặc Sheets/Excel đạt khi không có môi trường.

Chạy fmt, Clippy, test workspace, MSI feature và build. Reviewer độc lập kiểm tra mã, privacy, tương thích và hiệu năng. Đo baseline cùng máy và điều kiện, báo CPU, RAM private/working set, GPU khi có, thời gian startup và latency. Sửa lỗi nghiêm trọng và chạy lại.

Bàn giao commit, results.md, startup.log, ảnh so sánh giao diện, ma trận PASS/FAIL/BLOCKED/NOT RUN, benchmark, MSI/EXE/source ZIP và SHA256SUMS nếu build được. Phân biệt test trên binary cuối và bản build trước. Không push hoặc phát hành công khai khi chưa được yêu cầu.
