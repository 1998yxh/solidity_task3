// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

// 拍卖要调用的工厂接口,这里只有内部使用.
interface IAuctionFactory {
    function quoteUSD(
        address token,
        uint256 amount
    ) external view returns (uint256 usd8);

    function priceFeedSet(address token) external view returns (bool);

    function owner() external view returns (address);
}

contract Auction is Initializable, ReentrancyGuardUpgradeable, IERC721Receiver {
    // 竞拍合约的代码将在此处编写

    using SafeERC20 for IERC20;
    //业务数据
    address public factory;
    address public seller;

    //要拍卖的NFT合约
    address public nftAddress;
    uint256 public tokenId;

    //入仓时间
    uint256 public startTime;
    //拍卖持续时间
    uint256 public duration;
    bool public ended;
    bool public nfgDeposited; //nft是否存入

    //价格信息
    uint256 public startPriceUSD; //起拍价，美元计价

    //最高出价信息
    address public highestBidder;
    uint256 public highestBid; //原币种出价
    address public highestPaymentToken; //0 表示ETH

    // 事件
    event AuctionInitialized(
        address indexed factory,
        address indexed seller,
        address indexed nft,
        uint256 tokenId,
        uint256 duration,
        uint256 startPriceUsd
    );
    event NftDeposited(
        address indexed nft,
        uint256 indexed tokenId,
        uint256 startTime
    );

    event AuctionEndedNoBids(address indexed seller, address indexed nft, uint256 tokenId);

    event AuctionEndedWithWinner(
        address indexed seller,
        address indexed winner,
        address indexed paymentToken,
        uint256 amount,
        address nft,
        uint256 tokenId
    );

    event Refunded(
        address indexed bidder,
        address indexed paymentToken,
        uint256 amount
    );

    event BidPlaced(
        address indexed bidder,
        address indexed paymentToken,
        uint256 amount,
        uint256 usdAmount
    );

    //初始化创建拍卖：仅在proxy部署后由工厂调用一次
    function initialize(
        address _factory,
        address payable _seller,
        address _nftAddress,
        uint256 _tokenId,
        uint256 _duration,
        uint256 _startPriceUSD
    ) external initializer {
        //param valid
        require(_factory != address(0), "invalid factory");
        require(_seller != address(0), "invalid seller");
        require(_nftAddress != address(0), "invalid nft address");
        require(_duration >= 120, "invalid duration");
        require(_startPriceUSD > 0, "invalid start price");
        //初始化状态变量
        __ReentrancyGuard_init();
        factory = _factory;
        seller = _seller;
        nftAddress = _nftAddress;
        tokenId = _tokenId;
        startPriceUSD = _startPriceUSD;
        duration = _duration;
        startTime = block.timestamp;

        //发送拍卖初始化事件
        emit AuctionInitialized(
            _factory,
            _seller,
            _nftAddress,
            _tokenId,
            _duration,
            _startPriceUSD
        );
    }

    //NFT 入仓 开始计时
    function onERC721Received(
        address /*operator*/,
        address /*from*/,
        uint256 _tokenId,
        bytes calldata /*data*/
    ) external override returns (bytes4) {
        require(msg.sender == nftAddress, "invalid nft address");
        require(_tokenId == tokenId, "invalid token id");
        require(!nfgDeposited, "nft already deposited");
        nfgDeposited = true;
        startTime = block.timestamp;

        emit NftDeposited(nftAddress, tokenId, startTime);
        return this.onERC721Received.selector;
    }

    //视图检查
    function isActive() public view returns (bool) {
        if (ended || !nfgDeposited) {
            return false;
        }
        return
            nfgDeposited && (block.timestamp < startTime + duration) && !ended;
    }

    //出价，支持ETH和ERC20
    function bid(
        address _paymentToken,
        uint256 _amount
    ) public payable virtual nonReentrant {
        require(isActive(), "auction not active");
        //检查出价是否有效
        require(_amount > 0, "invalid amount");

        //查看工厂中是否已经有相关喂价
        require(
            IAuctionFactory(factory).priceFeedSet(_paymentToken),
            "payment token not supported"
        );

        if (_paymentToken == address(0)) {
            //ETH 出价
            require(msg.value == _amount, "eth value mismatch amount");
        } else {
            //ERC20 出价
            IERC20(_paymentToken).safeTransferFrom(
                msg.sender,
                address(this),
                _amount
            );
        }

        //价格判断
        uint256 payUsd = IAuctionFactory(factory).quoteUSD(
            _paymentToken,
            _amount
        );
        require(payUsd >= startPriceUSD, "bid below start price");

        //当前出价和历史最高出价比较
        if (highestBidder != address(0)) {
            uint256 highestUsd = IAuctionFactory(factory).quoteUSD(
                highestPaymentToken,
                highestBid
            );
            require(payUsd > highestUsd, "bid not high enough");
        }

        //记录历史最高出价
        address previousHighestBidder = highestBidder;
        uint256 previousHighestBid = highestBid;
        address previousHighestPaymentToken = highestPaymentToken;

        
        //退还之前的最高出价
        if (previousHighestBidder != address(0)) {
            if (previousHighestPaymentToken == address(0)) {
                //ETH 退款
                (bool sent, ) = payable(previousHighestBidder).call{
                    value: previousHighestBid
                }("");
                require(sent, "failed to refund eth");
            } else {
                //ERC20 退款
                IERC20(previousHighestPaymentToken).safeTransfer(
                    previousHighestBidder,
                    previousHighestBid
                );
            }
            emit Refunded(previousHighestBidder, previousHighestPaymentToken, previousHighestBid);
        }
        

        //更新最高出价
        highestBidder = msg.sender;
        highestBid = _amount;
        highestPaymentToken = _paymentToken;

        emit BidPlaced(highestBidder, highestPaymentToken, highestBid, payUsd);

    }

    //结束拍卖，任何人都可以调用
    function endAuction() external nonReentrant {       
        require(isActive() == false, "auction still active");

        

        //如果没有人出价，nft退还给卖家
        if (highestBid == 0 && highestBidder == address(0)) {
            IERC721(nftAddress).safeTransferFrom(
                address(this),
                seller,
                tokenId
            );
            emit AuctionEndedNoBids(seller, nftAddress, tokenId);
        } else {
            //有最高出价，nft给最高出价者，钱给卖家
            IERC721(nftAddress).safeTransferFrom(
                address(this),
                highestBidder,
                tokenId
            );
            //支付给卖家
            if (highestPaymentToken == address(0)) {
                //ETH 支付
                (bool sent, ) = payable(seller).call{value: highestBid}("");
                require(sent, "failed to pay seller eth");
            } else {
                //ERC20 支付
                IERC20(highestPaymentToken).safeTransfer(seller, highestBid);
            }
            emit AuctionEndedWithWinner(
                seller,
                highestBidder,
                highestPaymentToken,
                highestBid,
                nftAddress,
                tokenId
            );
        }

        ended = true;
    }
}